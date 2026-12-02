// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Production life cycle:
 *
 *   draft ──(startsAt − prepareHours, or "Prepare now")──► prepared
 *     │                                                       │
 *     └──────── startsAt + retention days ──► deleted ◄───────┘
 *
 * With autoActivate, a prepared production's EOLPC production is also
 * activated activateMinutes before the start (once). A local SRT or WebRTC
 * gateway production only has an intercom production: nothing to activate.
 *
 * Stopping (by hand, or at endsAt when set) deactivates the EOLPC
 * production and sends the commentator pages out of the desk; a local SRT or
 * WebRTC gateway production then refuses to run until it is started again. A start made after
 * endsAt is not stopped again automatically. Retention counts from endsAt
 * when set, else from startsAt.
 *
 * Preparing runs bootstrap() and records the result on the preset. Deleting
 * removes the EOLPC and intercom productions the preset created (never
 * ones it only reused or was pointed at, and never while on air) and the guest
 * slots and lines it added to those, then the preset itself.
 * A failed preparation is retried every few minutes while it is due.
 */
import { activate as activateEolpc, bootstrap, deactivate as deactivateEolpc, teardown } from './bootstrap.mjs';
import { StoreError } from './productions.mjs';

/**
 * The EOLPC and intercom production ids a preset created (and so may
 * delete), and the guest slots and lines it added to productions it did not
 * create (and so may remove). Recorded the moment each is made; presets saved
 * before that fall back to prepared.created.
 */
export const ownedOf = (p) => ({
  openLive: p.owned?.openLive ?? (p.prepared?.created?.openLive ? p.prepared.openLiveProductionId : null) ?? null,
  // A recorded null means let go (releaseIntercom), not "unknown".
  intercom: p.owned && 'intercom' in p.owned
    ? (p.owned.intercom ?? null)
    : (p.prepared?.created?.intercom ? p.prepared.intercomProductionId : null) ?? null,
  added: {
    slots: [...(p.owned?.added?.slots ?? [])],
    lines: [...(p.owned?.added?.lines ?? [])],
    previews: [...(p.owned?.added?.previews ?? [])],
  },
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RETRY_MS = 5 * 60_000;

/**
 * @param {object} opts
 * @param {ReturnType<import('./productions.mjs').openProductionStore>} opts.store
 * @param {Parameters<typeof bootstrap>[0]['call']} opts.call
 * @param {number} opts.retentionDays
 * @param {(msg: string) => void} opts.log
 * @param {() => void} [opts.onActivated]  called after an activation or mixer restart
 * @param {(id: string) => void} [opts.onStopped]  called after a stop, to send the commentator pages out
 * @param {() => number} [opts.now]
 */
export function createLifecycle({ store, call, retentionDays, log, onActivated = () => {}, onStopped = () => {}, now = () => Date.now() }) {
  /** @type {any[]} the last list read, as the store returns it */
  let presets = [];
  /** @type {Map<string, Promise<unknown>>} */
  const running = new Map();

  const deleteAt = (p) => {
    const from = p.endsAt ?? p.startsAt;
    return from ? new Date(from).getTime() + retentionDays * DAY : Infinity;
  };
  const stopAt = (p) => (p.endsAt ? new Date(p.endsAt).getTime() : Infinity);
  const prepareAt = (p) => (p.startsAt ? new Date(p.startsAt).getTime() - p.prepareHours * HOUR : Infinity);
  const activateAt = (p) =>
    p.startsAt && p.autoActivate ? new Date(p.startsAt).getTime() - p.activateMinutes * 60_000 : Infinity;
  /** @type {Map<string, Promise<unknown>>} */
  const activating = new Map();

  async function refresh() {
    presets = (await store.list()).items;
    return presets;
  }

  const find = (idOrName) => presets.find((p) => p.id === idOrName) ?? presets.find((p) => p.name === idOrName);
  /**
   * The preset as stored now. The cached list may predate what a run that just
   * ended recorded (e.g. `owned` after a failed setup).
   */
  const fresh = async (id) => (await refresh(), find(id));

  /** Runs (or joins the running) preparation of one preset. */
  function prepare(id) {
    if (running.has(id)) return running.get(id);
    const run = (async () => {
      const p = await fresh(id);
      if (!p) throw new StoreError(404, 'Production not found');
      const attemptAt = new Date(now()).toISOString();
      // What this preset created, kept across runs: a later run only finds it.
      const owned = ownedOf(p);
      try {
        const result = await bootstrap({
          call,
          name: p.name,
          positions: p.positions,
          linePrefix: p.linePrefix,
          content: p.content,
          transport: p.transport,
          openLive: p.openLive,
          intercom: p.intercom,
          // Not set (presets saved before it existed) = on.
          preview: p.transport === 'openlive' && p.sourcePreview !== false,
          added: owned.added,
          // Saved at once, so a step failing later cannot make it look reused.
          onCreated: async (kind, createdId) => {
            owned[kind] = createdId;
            await store.setServerFields(id, { owned: { ...owned } });
          },
          onAdded: async (kind, item) => {
            owned.added[kind].push(item);
            await store.setServerFields(id, { owned: { ...owned } });
          },
          log: (m) => log(`[${p.name}] ${m}`),
        });
        const created = {
          openLive: !!result.openLiveProductionId && owned.openLive === result.openLiveProductionId,
          intercom: owned.intercom === result.intercomProductionId,
        };
        result.warnings.forEach((w) => log(`[${p.name}] WARNING: ${w}`));
        return await store.setServerFields(id, {
          status: 'prepared',
          prepared: { ...result, created, at: attemptAt },
          owned,
          error: null,
          lastAttemptAt: attemptAt,
        });
      } catch (err) {
        if (err instanceof StoreError) throw err;
        log(`[${p.name}] setup failed: ${err.message}`);
        return store.setServerFields(id, { status: 'error', error: err.message, lastAttemptAt: attemptAt });
      }
    })().catch((err) => {
      // Deleted while it was being set up: nothing left to record.
      if (err instanceof StoreError && err.status === 404) return null;
      throw err;
    }).finally(async () => {
      running.delete(id);
      await refresh().catch(() => {});
    });
    running.set(id, run);
    return run;
  }

  /** @type {Map<string, Promise<unknown>>} */
  const stopping = new Map();

  /** Waits for a running setup, activation or stop of a preset (failures are reported where they started). */
  const settled = (id) => Promise.allSettled([running.get(id), activating.get(id), stopping.get(id)]);

  /**
   * Activates a prepared production's EOLPC production (by hand or when due).
   * A stopped local SRT or WebRTC gateway production is only allowed to run again.
   */
  function activate(id) {
    if (activating.has(id)) return activating.get(id);
    const run = (async () => {
      await stopping.get(id)?.catch(() => {});
      const p = await fresh(id);
      if (!p) throw new StoreError(404, 'Production not found');
      if (p.status !== 'prepared') throw new StoreError(409, 'Prepare the production first');
      const at = new Date(now()).toISOString();
      if (p.transport === 'srt' || p.transport === 'webrtc') {
        if (!p.stoppedAt) throw new StoreError(409, 'This production runs when a commentator joins; there is nothing to start');
        log(`[${p.name}] started again`);
        return await store.setServerFields(id, { activatedAt: at, stoppedAt: null, stopError: null, lastStopAttempt: null });
      }
      try {
        const result = await activateEolpc({ call, prepared: p.prepared, log: (m) => log(`[${p.name}] ${m}`) });
        if (result === 'already') log(`[${p.name}] EOLPC production is already active`);
        onActivated();
        return await store.setServerFields(id, {
          activatedAt: at, activateError: null, lastActivateAttempt: at,
          stoppedAt: null, stopError: null, lastStopAttempt: null,
        });
      } catch (err) {
        if (err instanceof StoreError) throw err;
        log(`[${p.name}] activation failed: ${err.message}`);
        await store.setServerFields(id, { activateError: err.message, lastActivateAttempt: at }).catch(() => {});
        throw new StoreError(502, err.message);
      }
    })().finally(async () => {
      activating.delete(id);
      await refresh().catch(() => {});
    });
    activating.set(id, run);
    return run;
  }

  const activationDue = (p, t) =>
    p.status === 'prepared' &&
    !p.activatedAt &&
    !p.stoppedAt &&
    t >= activateAt(p) &&
    t < stopAt(p) &&
    t < deleteAt(p) &&
    (!p.lastActivateAttempt || t - new Date(p.lastActivateAttempt).getTime() >= RETRY_MS);

  /**
   * Stops a production (by hand or at its end): deactivates its EOLPC
   * production and sends the commentator pages out of the desk.
   * @param {string} id
   * @param {string} [reason] for the log
   */
  function stop(id, reason = 'by hand') {
    if (stopping.has(id)) return stopping.get(id);
    const run = (async () => {
      await activating.get(id)?.catch(() => {});
      const p = await fresh(id);
      if (!p) throw new StoreError(404, 'Production not found');
      if (p.status !== 'prepared') throw new StoreError(409, 'This production has not been prepared, so there is nothing to stop');
      const at = new Date(now()).toISOString();
      try {
        if ((p.transport ?? 'openlive') === 'openlive') {
          const result = await deactivateEolpc({ call, prepared: p.prepared, log: (m) => log(`[${p.name}] ${m}`) });
          if (result === 'already') log(`[${p.name}] EOLPC production was not running`);
          onActivated();
        }
        onStopped(id);
        log(`[${p.name}] stopped (${reason})`);
        return await store.setServerFields(id, { stoppedAt: at, stopError: null, lastStopAttempt: at });
      } catch (err) {
        if (err instanceof StoreError) throw err;
        log(`[${p.name}] stop failed: ${err.message}`);
        await store.setServerFields(id, { stopError: err.message, lastStopAttempt: at }).catch(() => {});
        throw new StoreError(502, err.message);
      }
    })().finally(async () => {
      stopping.delete(id);
      await refresh().catch(() => {});
    });
    stopping.set(id, run);
    return run;
  }

  // Not when it was started (again) after its end: the producer chose to run on.
  const stopDue = (p, t) =>
    p.status === 'prepared' &&
    !p.stoppedAt &&
    t >= stopAt(p) &&
    !(p.activatedAt && new Date(p.activatedAt).getTime() >= stopAt(p)) &&
    (!p.lastStopAttempt || t - new Date(p.lastStopAttempt).getTime() >= RETRY_MS);

  /** Deletes a preset and what it created. Refused while its EOLPC production is on air. */
  async function remove(id) {
    // Let a setup or activation in progress finish first, so it neither records
    // into a deleted preset nor creates something after the teardown.
    await settled(id);
    await refresh();
    const p = find(id);
    if (!p) return;
    const done = await teardown({ call, owned: ownedOf(p), name: p.name, log: (m) => log(`[${p.name}] ${m}`) });
    if (!done) {
      throw new StoreError(409, p.openLive?.productionId
        ? `The EOLPC production "${p.name}" uses is running, and what was added to it can only be removed while it is stopped; stop it first`
        : `"${p.name}" is running in EOLPC; stop it first`);
    }
    await store.remove(p.id, p.rev);
    log(`[${p.name}] deleted`);
    await refresh();
  }

  /**
   * A prepared preset is switching to another intercom production: removes the
   * intercom production it created and the lines it added to the old one (never
   * what it was only pointed at), and forgets them. The next prepare() sets up
   * the new one.
   * @param {string} id
   * @param {{name: string, keep?: string|null}} opts  name: the preset's name before this save
   *   (what it created is called that); keep: the newly picked production, never removed
   */
  async function releaseIntercom(id, { name, keep }) {
    await settled(id);
    const p = await fresh(id);
    if (!p) throw new StoreError(404, 'Production not found');
    const owned = ownedOf(p);
    const ownedProduction = owned.intercom && String(owned.intercom) !== String(keep ?? '') ? owned.intercom : null;
    await teardown({
      call,
      owned: { openLive: null, intercom: ownedProduction, added: { slots: [], lines: owned.added.lines } },
      name,
      log: (m) => log(`[${p.name}] ${m}`),
    });
    await store.setServerFields(id, {
      owned: { ...owned, intercom: ownedProduction ? null : owned.intercom, added: { ...owned.added, lines: [] } },
    });
    log(`[${p.name}] switched intercom production`);
  }

  const isDue = (p, t) =>
    p.status !== 'prepared' &&
    t >= prepareAt(p) &&
    t < deleteAt(p) &&
    (p.status !== 'error' || !p.lastAttemptAt || t - new Date(p.lastAttemptAt).getTime() >= RETRY_MS);

  /** Prepares what is due and deletes what has expired; a slow run is not overlapped. */
  let ticking = null;
  const tick = () => (ticking ??= doTick().finally(() => (ticking = null)));

  async function doTick() {
    let list;
    try {
      const res = await store.list();
      if (res.offline) return;
      list = presets = res.items;
    } catch (err) {
      log(`production list unavailable: ${err.message}`);
      return;
    }
    const t = now();
    for (const p of list) {
      try {
        if (t >= deleteAt(p)) {
          log(`[${p.name}] expired (${retentionDays} days after ${p.endsAt ?? p.startsAt})`);
          await remove(p.id);
        } else if (stopDue(p, t)) {
          await stop(p.id, `broadcast ended ${p.endsAt}`);
        } else if (isDue(p, t)) {
          // Activation, if due too, follows on the next tick.
          await prepare(p.id);
        } else if (activationDue(p, t)) {
          await activate(p.id);
        }
      } catch (err) {
        log(`[${p.name}] ${err.message}`);
      }
    }
  }

  return {
    refresh,
    find,
    prepare,
    activate,
    stop,
    remove,
    releaseIntercom,
    tick,
    isDue: (p) => isDue(p, now()),
    get presets() {
      return presets;
    },
    /** Ids of the presets being prepared right now. */
    get preparing() {
      return [...running.keys()];
    },
    get activating() {
      return [...activating.keys()];
    },
    get stopping() {
      return [...stopping.keys()];
    },
    deleteAt,
    prepareAt,
  };
}
