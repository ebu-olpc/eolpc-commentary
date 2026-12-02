// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Production setup: makes sure an EOLPC production and an Open Intercom
 * production with the preset's name exist, with its content and one
 * commentator position each (EOLPC guest slot <-> intercom line).
 * Idempotent: existing productions, inputs, graphics and lines are reused, and
 * nothing already in a production is replaced.
 *
 * EOLPC
 *   sources, clips  library source ids, each on the lowest free video_in_<n>
 *                   (the first source is the main incoming stream)
 *   guest slots     position i (1-based) on video_in_<16 - i> (Whip, return feed
 *                   program-minus), the same top-down allocation as EOLPC
 *                   Studio's "Guest Slots"
 *   graphics        library graphic ids, each on the lowest free dsk_in_<n>
 *   pips            values.num_pips (EOLPC replaces `values` as a whole, so it is merged)
 * Intercom
 *   line            "<linePrefix><i>" per position
 *
 * EOLPC only accepts changes while a production is inactive; anything
 * that cannot be added is reported as a warning.
 *
 * Commentator preview (opts.preview): the input the commentators watch (the
 * main source, or the picked program input) gets `commentatorPreview: true`,
 * so EOLPC builds an undelayed WHEP output of it at activation (before the
 * source's time offsets; EOLPC v0.8.0, Eyevinn/open-live#626). Only SRT,
 * EFP and clip sources can have one: any other kind is a warning. In a picked
 * production the flag is recorded through onAdded('previews') and taken off
 * again by teardown().
 *
 * The producer may instead pick productions that already exist:
 *   EOLPC  the input the commentators watch, and per position an existing
 *              guest slot or a new one (added on the highest free input). Its
 *              other content is left as it is.
 *   Intercom   per position an existing line or a new "<linePrefix><i>".
 * What is added to a production this app did not create is reported through
 * onAdded the moment it exists, and teardown() removes it again (only if it is
 * unchanged), never the production itself.
 *
 * A local SRT production (transport 'srt') has no EOLPC production: only
 * its intercom production and lines are set up. Its media runs through Local
 * commentary on each commentator's computer. A WebRTC gateway production
 * (transport 'webrtc') is the same here: the pages connect to the gateway.
 */

const MAX_INPUTS = 16;
const MAX_GUEST_SLOTS = 4;
const MAX_DSK = 4;

/** Studio's defaults, used when a production created through the API has no values yet. */
const DEFAULT_VALUES = {
  pgm_resolution: '1920x1080',
  multiview_resolution: '1280x720',
  pgm_framerate: '25/1',
  multiview_framerate: '25/1',
  bitrate: 8000,
  multiview_bitrate: 4000,
  swap_pvw_pgm: false,
  num_aux_buses: '0',
  num_groups: '0',
  num_pips: '0',
  ebu_main: false,
  mix_latency: 100,
  clock: '',
};

export function guestSlotMixerInput(index) {
  return `video_in_${MAX_INPUTS - 1 - index}`;
}

const isLive = (ol) => ol.status === 'active' || ol.status === 'activating';

/**
 * @param {object} opts
 * @param {(up: 'ol'|'ic', method: string, path: string, body?: unknown) => Promise<Response>} opts.call
 * @param {string} opts.name
 * @param {number} opts.positions
 * @param {string} opts.linePrefix
 * @param {{sources?: string[], clips?: string[], graphics?: string[], pips?: number}} [opts.content]
 * @param {'openlive'|'srt'|'webrtc'} [opts.transport]
 * @param {(kind: 'openLive'|'intercom', id: string) => Promise<void>} [opts.onCreated]
 *        called the moment a production is created, before the setup goes on, so
 *        ownership is recorded even if a later step fails
 * @param {{productionId: string, programInput: string, slots: string[]} | null} [opts.openLive]
 *        an existing EOLPC production to use instead of creating one
 * @param {{productionId: string|null, lines: string[]}} [opts.intercom]
 *        an existing intercom production to use (productionId null = create one)
 * @param {{slots: AddedSlot[], lines: AddedLine[], previews?: AddedPreview[]}} [opts.added]  what earlier runs added, reused
 * @param {(kind: 'slots'|'lines'|'previews', item: AddedSlot|AddedLine|AddedPreview) => Promise<void>} [opts.onAdded]
 *        called the moment a guest slot, line or preview flag is added to a production this app did not create
 * @param {boolean} [opts.preview]  give the watched input a commentator preview (EOLPC only)
 * @param {(msg: string) => void} opts.log
 *
 * @typedef {{productionId: string, mixerInput: string, position: number}} AddedSlot
 * @typedef {{productionId: string, lineId: string, name: string, position: number}} AddedLine
 * @typedef {{productionId: string, mixerInput: string, sourceId: string}} AddedPreview
 */
export async function bootstrap({
  call, name, positions, linePrefix, content = {}, transport = 'openlive',
  openLive = null, intercom = null, added = { slots: [], lines: [] }, preview = false,
  onCreated = async () => {}, onAdded = async () => {}, log,
}) {
  const count = Math.max(1, Math.min(MAX_GUEST_SLOTS, positions));
  const warnings = [];
  const created = { openLive: false, intercom: false };
  const labels = Array.from({ length: count }, (_, i) => `${linePrefix}${i + 1}`);
  let ol = { olId: null, slots: labels.map(() => null), programInput: null };
  if (transport === 'openlive') {
    ol = openLive?.productionId
      ? await useEolpc({ call, choice: openLive, count, added, preview, warnings, onAdded, log })
      : {
          ...(await setupEolpc({ call, name, count, content, preview, warnings, created, onCreated, log })),
          slots: labels.map((_, i) => guestSlotMixerInput(i)),
        };
  }
  const { intercomProductionId, lines } = intercom?.productionId
    ? await useIntercom({ call, choice: intercom, labels, added: added.lines ?? [], warnings, onAdded, log })
    : await setupIntercom({ call, name, labels, created, onCreated, log });
  return {
    name,
    openLiveProductionId: ol.olId,
    intercomProductionId,
    // The input the commentators watch (the main source, or the picked program input).
    programInput: ol.programInput,
    // Whether that input has a commentator preview (an undelayed WHEP output once active).
    preview: !!ol.preview,
    created,
    // Positions keep "<linePrefix><i>" as their name (links, Companion), whatever line they talk on.
    positions: labels.map((label, i) => ({
      index: i + 1,
      label,
      mixerInput: ol.slots[i],
      intercomLineId: lines[i]?.id ?? null,
      lineName: lines[i]?.name ?? null,
    })),
    warnings,
  };
}

const json = async (res, what) => {
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
};

/**
 * Turns a source assignment's commentator preview on or off. EOLPC's POST
 * replaces the whole assignment, so its other fields are sent again. Returns
 * whether the flag is now as asked: EOLPC refuses it (400) on source kinds
 * without a preview, and a version before v0.8.0 drops the field silently.
 */
async function setPreviewFlag({ call, olId, assignment, on, warnings, log, where }) {
  const entry = {
    sourceId: assignment.sourceId,
    mixerInput: assignment.mixerInput,
    ...(assignment.returnFeed ? { returnFeed: assignment.returnFeed } : {}),
    ...(assignment.record ? { record: assignment.record } : {}),
    ...(on ? { commentatorPreview: true } : {}),
  };
  const res = await call('ol', 'POST', `/api/v1/productions/${encodeURIComponent(olId)}/sources`, entry);
  if (on && res.status === 400) {
    warnings.push(`${assignment.mixerInput}${where} cannot have a commentator preview (EOLPC has them only for SRT, EFP and clip sources); the commentators see the PGM`);
    return false;
  }
  const body = await json(res, `${on ? 'add' : 'remove'} the commentator preview on ${assignment.mixerInput}`);
  if (on && !body.commentatorPreview) {
    warnings.push('this EOLPC has no commentator previews (needs v0.8.0 or later); the commentators see the PGM');
    return false;
  }
  assignment.commentatorPreview = on || undefined;
  log(`${on ? 'Added' : 'Removed'} the commentator preview on ${assignment.mixerInput}${where}`);
  return true;
}

/** EOLPC production with guest slots and content; returns its id, the main source's input and whether it has a preview. */
async function setupEolpc({ call, name, count, content, preview, warnings, created, onCreated, log }) {
  const list = await json(await call('ol', 'GET', '/api/v1/productions'), 'list EOLPC productions');
  const prods = (Array.isArray(list) ? list : (list.productions ?? [])).filter((p) => p.name === name);
  let ol = prods.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (ol) {
    log(`EOLPC production "${name}" exists (${ol.id ?? ol._id}, ${ol.status})`);
  } else {
    ol = await json(await call('ol', 'POST', '/api/v1/productions', { name }), 'create EOLPC production');
    created.openLive = true;
    log(`Created EOLPC production "${name}" (${ol.id ?? ol._id})`);
    await onCreated('openLive', String(ol.id ?? ol._id));
  }
  const olId = ol.id ?? ol._id;
  const olPath = `/api/v1/productions/${encodeURIComponent(olId)}`;
  const sources = [...(ol.sources ?? [])];
  const used = new Set(sources.map((s) => s.mixerInput));
  const addSource = async (entry, what) => {
    await json(await call('ol', 'POST', `${olPath}/sources`, entry), `add ${what} on ${entry.mixerInput}`);
    sources.push(entry);
    used.add(entry.mixerInput);
    log(`Added ${what} on ${entry.mixerInput}`);
  };

  // Guest slots first: their inputs are fixed.
  const guestInputs = Array.from({ length: count }, (_, i) => guestSlotMixerInput(i));
  for (const [i, mixerInput] of guestInputs.entries()) {
    const existing = sources.find((s) => s.mixerInput === mixerInput);
    if (existing?.returnFeed) continue;
    if (existing) {
      warnings.push(`${mixerInput} is used by source "${existing.sourceId}", not a guest slot; position ${i + 1} has no EOLPC slot`);
      continue;
    }
    if (isLive(ol)) {
      warnings.push(`production is ${ol.status}; deactivate it and prepare again to add guest slot ${mixerInput}`);
      continue;
    }
    await addSource({ sourceId: 'Whip', mixerInput, returnFeed: { synced: 'program-minus' } }, 'guest slot');
  }

  // Sources and clips from the bottom up, skipping inputs kept for guest slots.
  const wanted = [
    ...(content.sources ?? []).map((id, i) => ({ id, what: i === 0 ? 'main source' : 'source' })),
    ...(content.clips ?? []).map((id) => ({ id, what: 'clip' })),
  ];
  for (const { id, what } of wanted) {
    if (sources.some((s) => s.sourceId === id)) continue;
    if (isLive(ol)) {
      warnings.push(`production is ${ol.status}; deactivate it and prepare again to add ${what} ${id}`);
      continue;
    }
    const free = Array.from({ length: MAX_INPUTS }, (_, n) => `video_in_${n}`).find(
      (input) => !used.has(input) && !guestInputs.includes(input),
    );
    if (!free) {
      warnings.push(`no free mixer input for ${what} ${id}`);
      continue;
    }
    await addSource({ sourceId: id, mixerInput: free }, what);
  }

  // Graphics on downstream keyers.
  const assigned = [...(ol.graphicAssignments ?? [])];
  for (const graphicId of content.graphics ?? []) {
    if (assigned.some((g) => g.graphicId === graphicId)) continue;
    if (isLive(ol)) {
      warnings.push(`production is ${ol.status}; deactivate it and prepare again to add graphic ${graphicId}`);
      continue;
    }
    const dskInput = Array.from({ length: MAX_DSK }, (_, n) => `dsk_in_${n}`).find((d) => !assigned.some((g) => g.dskInput === d));
    if (!dskInput) {
      warnings.push(`no free DSK for graphic ${graphicId}`);
      continue;
    }
    await json(await call('ol', 'POST', `${olPath}/graphics`, { graphicId, dskInput }), `add graphic on ${dskInput}`);
    assigned.push({ graphicId, dskInput });
    log(`Added graphic on ${dskInput}`);
  }

  // Picture-in-picture count. The layouts themselves are drawn in Studio.
  if (content.pips !== undefined && Number(ol.values?.num_pips ?? 0) !== content.pips) {
    if (isLive(ol)) {
      warnings.push(`production is ${ol.status}; deactivate it and prepare again to set ${content.pips} PiP(s)`);
    } else {
      const values = { ...(ol.values ?? DEFAULT_VALUES), num_pips: String(content.pips) };
      await json(await call('ol', 'PATCH', olPath, { values }), 'set PiPs');
      log(`Set ${content.pips} PiP(s)`);
    }
  }

  // The main source is what the commentators watch: undelayed, when it has a preview.
  const main = content.sources?.[0] ? sources.find((s) => s.sourceId === content.sources[0]) : undefined;
  let previewOn = !!main?.commentatorPreview;
  if (main && preview !== previewOn) {
    if (isLive(ol)) {
      if (preview) warnings.push(`production is ${ol.status}; stop it and prepare again to add the commentator preview`);
    } else if (await setPreviewFlag({ call, olId, assignment: main, on: preview, warnings, log, where: '' })) {
      previewOn = preview;
    }
  }
  return { olId, programInput: main?.mixerInput ?? null, preview: previewOn };
}

const isGuestSlot = (s) => !!s?.returnFeed;
const sourceAt = (ol, mixerInput) => (ol.sources ?? []).find((s) => s.mixerInput === mixerInput);

async function readEolpc(call, id) {
  const res = await call('ol', 'GET', `/api/v1/productions/${encodeURIComponent(id)}`);
  if (res.status === 404) throw new Error(`EOLPC production ${id} no longer exists; pick another one`);
  return json(res, 'read EOLPC production');
}

/**
 * An existing EOLPC production: checks the program input and the picked
 * guest slots, and adds a guest slot for each position set to 'new' (reusing
 * one an earlier run added, if it is still there).
 */
async function useEolpc({ call, choice, count, added: addedAll, preview, warnings, onAdded, log }) {
  const olId = choice.productionId;
  const added = addedAll.slots ?? [];
  const ol = await readEolpc(call, olId);
  log(`Using EOLPC production "${ol.name}" (${olId}, ${ol.status})`);
  const program = sourceAt(ol, choice.programInput);
  if (!program) warnings.push(`${choice.programInput} has no source in "${ol.name}"; the commentators' program input is missing`);

  // The program input's commentator preview. Turned on here, it is recorded and taken off with the preset;
  // one the production already had is left as it is.
  let previewOn = !!program?.commentatorPreview;
  if (program && preview && !previewOn) {
    if (isLive(ol)) {
      warnings.push(`"${ol.name}" is ${ol.status}; stop it and prepare again to add the commentator preview on ${choice.programInput}`);
    } else if (await setPreviewFlag({ call, olId, assignment: program, on: true, warnings, log, where: ` in "${ol.name}"` })) {
      previewOn = true;
      const item = { productionId: olId, mixerInput: program.mixerInput, sourceId: program.sourceId };
      const known = (addedAll.previews ?? []).some((p) => p.productionId === olId && p.mixerInput === item.mixerInput && p.sourceId === item.sourceId);
      if (!known) await onAdded('previews', item);
    }
  } else if (program && !preview && previewOn && !isLive(ol)) {
    // Turned off on the preset: only a flag this app added comes off.
    const mine = (addedAll.previews ?? []).some((p) => p.productionId === olId && p.mixerInput === program.mixerInput && p.sourceId === program.sourceId);
    if (mine && (await setPreviewFlag({ call, olId, assignment: program, on: false, warnings, log, where: ` in "${ol.name}"` }))) previewOn = false;
  }
  const sources = [...(ol.sources ?? [])];
  const picked = new Set(choice.slots.filter((s) => s !== 'new'));
  const slots = [];
  for (let i = 0; i < count; i++) {
    const want = choice.slots[i] ?? 'new';
    if (want !== 'new') {
      if (isGuestSlot(sourceAt({ sources }, want))) slots.push(want);
      else {
        warnings.push(`${want} in "${ol.name}" is not a guest slot (any more); position ${i + 1} has no EOLPC slot`);
        slots.push(null);
      }
      continue;
    }
    const earlier = added.find((a) => a.productionId === olId && a.position === i + 1 && isGuestSlot(sourceAt({ sources }, a.mixerInput)));
    if (earlier) {
      slots.push(earlier.mixerInput);
      continue;
    }
    if (isLive(ol)) {
      warnings.push(`"${ol.name}" is ${ol.status}; a guest slot for position ${i + 1} can only be added while it is stopped`);
      slots.push(null);
      continue;
    }
    // From the top down, like Studio's guest slots, never on an input in use or picked for someone else.
    const free = Array.from({ length: MAX_INPUTS }, (_, n) => `video_in_${MAX_INPUTS - 1 - n}`).find(
      (input) => !sources.some((s) => s.mixerInput === input) && !picked.has(input) && !slots.includes(input) && input !== choice.programInput,
    );
    if (!free) {
      warnings.push(`no free mixer input in "${ol.name}" for a guest slot for position ${i + 1}`);
      slots.push(null);
      continue;
    }
    const entry = { sourceId: 'Whip', mixerInput: free, returnFeed: { synced: 'program-minus' } };
    await json(await call('ol', 'POST', `/api/v1/productions/${encodeURIComponent(olId)}/sources`, entry), `add guest slot on ${free}`);
    sources.push(entry);
    log(`Added guest slot on ${free} in "${ol.name}"`);
    await onAdded('slots', { productionId: olId, mixerInput: free, position: i + 1 });
    slots.push(free);
  }
  return { olId, slots, programInput: choice.programInput, preview: previewOn };
}

/** Every intercom production. (intercom-manager answers 500, not 404, for an id it does not have.) */
async function listIntercom(call) {
  const all = [];
  for (let offset = 0; ; offset += 100) {
    const page = await json(
      await call('ic', 'GET', `/api/v1/productionlist?limit=100&offset=${offset}&extended=true`),
      'list intercom productions',
    );
    all.push(...(page.productions ?? []));
    if (!page.productions?.length || offset + 100 >= (page.totalItems ?? 0)) return all;
  }
}

/** Intercom production with one line per position; returns its id and {id, name} per line. */
async function setupIntercom({ call, name, labels: wantedLines, created, onCreated, log }) {
  let ic = (await listIntercom(call)).find((p) => p.name === name);
  if (ic) {
    log(`Intercom production "${name}" exists (${ic.productionId})`);
    for (const line of wantedLines) {
      if ((ic.lines ?? []).some((l) => l.name === line)) continue;
      await json(
        await call('ic', 'POST', `/api/v1/production/${ic.productionId}/line`, { name: line, programOutputLine: false }),
        `add intercom line ${line}`,
      );
      log(`Added intercom line ${line}`);
    }
  } else {
    const made = await json(
      await call('ic', 'POST', '/api/v1/production', {
        name,
        lines: wantedLines.map((l) => ({ name: l, programOutputLine: false })),
      }),
      'create intercom production',
    );
    ic = { productionId: made.productionId };
    created.intercom = true;
    log(`Created intercom production "${name}" (${ic.productionId})`);
    await onCreated('intercom', String(ic.productionId));
  }
  const fresh = await json(await call('ic', 'GET', `/api/v1/production/${ic.productionId}`), 'read intercom production');
  return {
    intercomProductionId: String(ic.productionId),
    lines: wantedLines.map((line) => ({ id: (fresh.lines ?? []).find((l) => l.name === line)?.id ?? null, name: line })),
  };
}

/**
 * An existing intercom production: each position talks on the line picked for
 * it, or on a new "<linePrefix><i>" line (reused if it already exists; only a
 * line this app adds is recorded through onAdded).
 */
async function useIntercom({ call, choice, labels, added, warnings, onAdded, log }) {
  const icId = String(choice.productionId);
  const ic = (await listIntercom(call)).find((p) => String(p.productionId) === icId);
  if (!ic) throw new Error(`Intercom production ${icId} no longer exists; pick another one`);
  log(`Using intercom production "${ic.name}" (${icId})`);
  const readLines = async () =>
    (await json(await call('ic', 'GET', `/api/v1/production/${icId}`), 'read intercom production')).lines ?? [];
  let lines = await readLines();
  const out = [];
  for (const [i, label] of labels.entries()) {
    const want = choice.lines[i] ?? 'new';
    if (want !== 'new') {
      const line = lines.find((l) => String(l.id) === want);
      if (!line) warnings.push(`line ${want} is gone from intercom production "${ic.name}"; position ${i + 1} has no intercom line`);
      out.push({ id: line ? String(line.id) : null, name: line?.name ?? null });
      continue;
    }
    const earlier = added.find((a) => a.productionId === icId && a.position === i + 1 && lines.some((l) => String(l.id) === a.lineId));
    let line = earlier ? lines.find((l) => String(l.id) === earlier.lineId) : lines.find((l) => l.name === label);
    if (!line) {
      await json(
        await call('ic', 'POST', `/api/v1/production/${icId}/line`, { name: label, programOutputLine: false }),
        `add intercom line ${label}`,
      );
      lines = await readLines();
      line = lines.find((l) => l.name === label);
      if (!line) throw new Error(`intercom line ${label} was added but is not listed`);
      log(`Added intercom line ${label} to "${ic.name}"`);
      await onAdded('lines', { productionId: icId, lineId: String(line.id), name: label, position: i + 1 });
    }
    out.push({ id: String(line.id), name: line.name });
  }
  return { intercomProductionId: icId, lines: out };
}

/**
 * Activates (starts) the prepared EOLPC production. Returns 'activated',
 * or 'already' when it is active or activating. (A production's `pipeline`
 * field is a separate, optional Strom pipeline; it says nothing about the mixer.)
 */
export async function activate({ call, prepared, log }) {
  if (!prepared) throw new Error('not prepared yet');
  if (!prepared.openLiveProductionId) throw new Error('this production has no EOLPC production to activate');
  const path = `/api/v1/productions/${encodeURIComponent(prepared.openLiveProductionId)}`;
  const res = await call('ol', 'GET', path);
  if (!res.ok) throw new Error(`read EOLPC production: HTTP ${res.status} ${await res.text()}`);
  const ol = await res.json();
  if (isLive(ol)) return 'already';
  const act = await call('ol', 'POST', `${path}/activate`);
  if (!act.ok) throw new Error(`activate EOLPC production: HTTP ${act.status} ${await act.text()}`);
  log(`Activated EOLPC production "${ol.name}"`);
  return 'activated';
}

/**
 * Stops (deactivates) the prepared EOLPC production. Returns 'stopped', or
 * 'already' when it is not running.
 */
export async function deactivate({ call, prepared, log }) {
  if (!prepared?.openLiveProductionId) return 'already';
  const path = `/api/v1/productions/${encodeURIComponent(prepared.openLiveProductionId)}`;
  const res = await call('ol', 'GET', path);
  if (res.status === 404) return 'already';
  if (!res.ok) throw new Error(`read EOLPC production: HTTP ${res.status} ${await res.text()}`);
  const ol = await res.json();
  if (!isLive(ol)) return 'already';
  const off = await call('ol', 'POST', `${path}/deactivate`);
  if (!off.ok) throw new Error(`stop EOLPC production: HTTP ${off.status} ${await off.text()}`);
  log(`Stopped EOLPC production "${ol.name}"`);
  return 'stopped';
}

/**
 * Removes the EOLPC and intercom productions a preset created (`owned`: the
 * ids recorded when they were created), never ones it only reused. A
 * production is only deleted while it still has the preset's name, so an id
 * that now belongs to something else is left alone. Nothing is deleted while
 * the EOLPC production is on air: returns false then.
 *
 * Guest slots and lines it added to productions it did not create
 * (`owned.added`) are removed, each only while it is still what was added: a
 * guest slot at the same input, a line with the same name. Guest slots can only
 * be removed while that EOLPC production is stopped: returns false
 * (nothing removed) while it runs.
 *
 * @param {object} opts
 * @param {{openLive?: string|null, intercom?: string|null, added?: {slots?: AddedSlot[], lines?: AddedLine[]}}} opts.owned
 * @param {string} opts.name
 */
export async function teardown({ call, owned, name, log }) {
  const addedSlots = owned?.added?.slots ?? [];
  const addedLines = owned?.added?.lines ?? [];
  const addedPreviews = owned?.added?.previews ?? [];
  // Read every EOLPC production first, so nothing is removed if one of them is running.
  const olById = new Map();
  for (const productionId of new Set([...addedSlots, ...addedPreviews].map((s) => s.productionId))) {
    const res = await call('ol', 'GET', `/api/v1/productions/${encodeURIComponent(productionId)}`);
    if (res.status === 404) continue;
    const ol = await json(res, 'read EOLPC production');
    if (isLive(ol)) {
      log(`EOLPC production "${ol.name}" is ${ol.status}; what was added to it can only be removed while it is stopped`);
      return false;
    }
    olById.set(productionId, ol);
  }
  // Preview flags first: an input whose source is still the one flagged gets it taken off.
  for (const p of addedPreviews) {
    const ol = olById.get(p.productionId);
    const assignment = ol && sourceAt(ol, p.mixerInput);
    if (!ol) continue;
    if (!assignment?.commentatorPreview || assignment.sourceId !== p.sourceId) {
      log(`${p.mixerInput} in "${ol.name}" no longer has the commentator preview added for it; leaving it`);
      continue;
    }
    await setPreviewFlag({ call, olId: p.productionId, assignment, on: false, warnings: [], log, where: ` in "${ol.name}"` });
  }
  for (const slot of addedSlots) {
    const ol = olById.get(slot.productionId);
    if (!ol) {
      log(`EOLPC production ${slot.productionId} is already gone`);
    } else if (!isGuestSlot(sourceAt(ol, slot.mixerInput))) {
      log(`${slot.mixerInput} in "${ol.name}" is no longer the guest slot added for position ${slot.position}; leaving it`);
    } else {
      const path = `/api/v1/productions/${encodeURIComponent(slot.productionId)}/sources/${encodeURIComponent(slot.mixerInput)}`;
      const del = await call('ol', 'DELETE', path);
      if (!del.ok && del.status !== 404) throw new Error(`remove guest slot ${slot.mixerInput}: HTTP ${del.status} ${await del.text()}`);
      log(`Removed the guest slot on ${slot.mixerInput} from "${ol.name}"`);
    }
  }
  if (addedLines.length) {
    const productions = await listIntercom(call);
    for (const line of addedLines) {
      const ic = productions.find((p) => String(p.productionId) === line.productionId);
      const current = ic?.lines?.find((l) => String(l.id) === line.lineId);
      if (!ic) {
        log(`Intercom production ${line.productionId} is already gone`);
      } else if (current?.name !== line.name) {
        log(`Line ${line.lineId} in "${ic.name}" is ${current ? `now called "${current.name}"` : 'already gone'}; leaving it`);
      } else {
        const del = await call('ic', 'DELETE', `/api/v1/production/${encodeURIComponent(line.productionId)}/line/${encodeURIComponent(line.lineId)}`);
        if (!del.ok) throw new Error(`remove intercom line ${line.name}: HTTP ${del.status} ${await del.text()}`);
        log(`Removed intercom line ${line.name} from "${ic.name}"`);
      }
    }
  }
  if (owned?.openLive) {
    const path = `/api/v1/productions/${encodeURIComponent(owned.openLive)}`;
    const res = await call('ol', 'GET', path);
    if (res.ok) {
      const ol = await res.json();
      if (ol.name !== name) {
        log(`EOLPC production ${owned.openLive} is now called "${ol.name}"; not deleting it`);
      } else if (isLive(ol)) {
        log(`EOLPC production "${ol.name}" is ${ol.status}; not deleting it`);
        return false;
      } else {
        const del = await call('ol', 'DELETE', path);
        if (!del.ok && del.status !== 404) throw new Error(`delete EOLPC production: HTTP ${del.status} ${await del.text()}`);
        log(`Deleted EOLPC production "${ol.name}"`);
      }
    } else if (res.status !== 404) {
      throw new Error(`read EOLPC production: HTTP ${res.status} ${await res.text()}`);
    }
  }
  if (owned?.intercom) {
    const ic = (await listIntercom(call)).find((p) => String(p.productionId) === String(owned.intercom));
    if (!ic) {
      log(`Intercom production ${owned.intercom} is already gone`);
    } else if (ic.name !== name) {
      log(`Intercom production ${owned.intercom} is now called "${ic.name}"; not deleting it`);
    } else {
      const del = await call('ic', 'DELETE', `/api/v1/production/${encodeURIComponent(owned.intercom)}`);
      if (!del.ok) throw new Error(`delete intercom production: HTTP ${del.status} ${await del.text()}`);
      log(`Deleted intercom production "${ic.name}" (${owned.intercom})`);
    }
  }
  return true;
}
