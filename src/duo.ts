// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { AudioEngine, isOnAir, isOnAirPaused, modeOf, type AudioState } from './audio-engine';
import { OI_DEFAULT_URL, connectOpenIntercomSeat, type OiStatus } from './companion-oi';
import { Controls, connectBridge } from './controls';
import { deckLayoutPicker } from './deck-layout';
import { chip, describeProcess, meters, setChip, slider, stoppedCard, tapHold, toaster } from './desk-ui';
import { GatewayCommentary, fetchWebrtcConfig, hostOf, type LegName, type WebrtcConfig } from './gateway';
import { deckHealth, gatewayHealth, srtHealth, webrtcHealth, type LinkHealth } from './health';
import { setCommentatorToken } from './intercom';
import { IntercomLines } from './intercom-lines';
import { describePatch, levelsOf } from './levels';
import { airSwitches, audioPanel } from './audio-panel';
import { describeProfile, detectKind, KIND_NAMES, profileToApply } from './devices';
import { lineKeysView } from './line-keys';
import { LocalCommentary } from './local';
import { localSetup } from './local-setup';
import { EolpcGuest } from './eolpc';
import { pictureView } from './picture';
import { makeTimePicture, serverClock, type ServerClock } from './time-picture';
import { unitPowerBar } from './unit-power';
import { fillSelect, h, listDevices, store } from './util';

/**
 * A desk for two commentators at one computer (a commentary unit): one page,
 * one picture, and per commentator their own microphone, headphones, ON AIR,
 * INTERCOM, COUGH, intercom lines and position in the production.
 *
 * Link (built by the producer page, "Desk link for two"): the one-person link's
 * fields for commentator 1, the same with a 2 for commentator 2, and duo=1:
 *   /?duo=1&local=1&icp=…&pos=…&pos2=…&name=…&name2=…&icl=…&icl2=…#c=…&c2=…
 *   /?duo=1&invite=…&invite2=…&src=…&icp=…&pos=…&pos2=…&…#c=…&c2=…&t=…&t2=…  (EOLPC; src = the input
 *                                                                              whose undelayed preview to watch)
 *   /?duo=1&webrtc=1&icp=…&pos=…&pos2=…&…#c=…&c2=…                          (WebRTC gateway)
 *
 * EOLPC: each commentator is an EOLPC guest of their own (their own slot,
 * and the program minus themselves in their headphones).
 * Local SRT: one Local commentary session takes the program once and sends each
 * commentary to its own SRT output.
 * WebRTC gateway: commentator 1's session plays the incoming stream (and the PGM)
 * once for both; each commentary goes to its own position's WHIP address.
 *
 * Meant to be run from the Stream Deck (Companion's Open Intercom module, once
 * per commentator on ports 12345 and 12346, see companion-oi.ts): the page's
 * buttons are a fallback.
 * Each commentator's microphone level is in the page (a sound card without
 * faders), as are their program and intercom levels.
 */

interface SeatLink {
  /** 1 or 2. */
  n: number;
  position: string;
  name: string;
  line: string | null;
  token: string;
  invite: string;
  inviteToken: string;
}

/**
 * Each commentator's devices are guessed from their names on a commentary unit, in order:
 * the Wave XLR Pro's Mic / Headphone 1 and 2, the RØDECaster's Mic 1 / 2 and Chat / Main.
 */
const MIC_GUESS = [[/mic\s*1\b/i], [/mic\s*2\b/i]];
const OUT_GUESS = [
  [/headphone\s*1\b/i, /chat/i],
  [/headphone\s*2\b/i, /main|system/i],
];

function readLinks(): { seats: SeatLink[]; transport: 'openlive' | 'srt' | 'webrtc'; icp?: string; sourceInput?: string } {
  const q = new URLSearchParams(window.location.search);
  const frag = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const seats = [1, 2].map((n) => {
    const k = n === 1 ? '' : '2';
    return {
      n,
      position: q.get(`pos${k}`) ?? `commentator${n}`,
      name: q.get(`name${k}`) ?? store.get(`duo.name${n}`, ''),
      line: q.get(`icl${k}`),
      token: frag.get(`c${k}`) ?? '',
      invite: q.get(`invite${k}`) ?? '',
      inviteToken: frag.get(`t${k}`) ?? '',
    };
  });
  const transport = q.get('local') === '1' ? 'srt' : q.get('webrtc') === '1' ? 'webrtc' : 'openlive';
  // src: EOLPC's program input, to pick its commentator preview.
  return { seats, transport, icp: q.get('icp') ?? undefined, sourceInput: q.get('src') ?? undefined };
}

export function mountDuo(root: HTMLElement): void {
  const link = readLinks();
  const engines = link.seats.map((seat) => {
    const engine = new AudioEngine();
    const saved = store.get<Partial<AudioState>>(`duo.levels${seat.n}`, {});
    engine.update({
      programReturnLevel: saved.programReturnLevel ?? 1,
      intercomReturnLevel: saved.intercomReturnLevel ?? 1,
      micLevel: saved.micLevel ?? 1,
      // Hearing yourself and the other commentator: off unless chosen (a RØDECaster does both itself).
      sidetoneLevel: saved.sidetoneLevel ?? 0,
      otherLevel: saved.otherLevel ?? 0,
      duckDb: saved.duckDb ?? -15,
      airLimiter: saved.airLimiter ?? true,
      airLowCut: saved.airLowCut ?? true,
    });
    return engine;
  });

  // ---- Setup screen ------------------------------------------------------
  const setup = h('form', { class: 'setup card duo-setup' });
  const joinBtn = h('button', { class: 'primary big', type: 'submit' }, 'Join commentary');
  const setupError = h('p', { class: 'error', hidden: true });
  const fields = link.seats.map((seat) => ({
    name: h('input', { type: 'text', value: seat.name, placeholder: `Commentator ${seat.n}`, required: true }),
    mic: h('select'),
    out: h('select'),
    cam: h('input', { type: 'checkbox', checked: store.get(`duo.cam${seat.n}`, false) }),
    camDev: h('select'),
  }));
  // WebRTC gateway: each position's settings from the server (its own WHIP address); loaded before Join.
  let gatewayConfigs: WebrtcConfig[] | null = null;
  const gatewayBox = link.transport === 'webrtc' ? h('div', { class: 'local-box' }, h('p', { class: 'muted' }, 'Loading the production’s WebRTC settings…')) : null;
  // The camera row, for commentator 1 only (a unit has one camera): hidden for a production that sends no picture.
  const camRows = fields.map((f) => h('div', { class: 'cam-row' }, h('label', { class: 'row' }, f.cam, 'Send camera'), h('label', {}, 'Camera', f.camDev)));
  const syncCam = () =>
    fields.forEach((f, i) => {
      f.camDev.disabled = !f.cam.checked;
      camRows[i].hidden =
        i > 0 ||
        (link.transport === 'srt' && local?.configs()[i]?.video !== 'webcam') ||
        (link.transport === 'webrtc' && gatewayConfigs?.[i]?.video !== 'webcam');
    });
  fields.forEach((f) => f.cam.addEventListener('change', syncCam));
  const local = link.transport === 'srt'
    ? localSetup({
        tokens: link.seats.map((s) => s.token),
        isActive: () => setup.isConnected,
        onChange: () => {
          joinBtn.disabled = !local?.ready();
          syncCam();
        },
      })
    : null;
  if (local || gatewayBox) joinBtn.disabled = true;
  if (gatewayBox) {
    Promise.all(link.seats.map((s) => fetchWebrtcConfig(s.token)))
      .then((cfgs) => {
        gatewayConfigs = cfgs;
        syncCam();
        gatewayBox.replaceChildren(
          h(
            'p',
            { class: 'muted keys' },
            `${cfgs[0].production}: incoming stream from ${hostOf(cfgs[0].input.url)}${cfgs[0].pgm ? `, PGM from ${hostOf(cfgs[0].pgm.url)}` : ''}, commentary to ${cfgs.map((c, i) => `${hostOf(c.output.url)} (${link.seats[i].position})`).join(' and ')} (WebRTC, nothing to install).`,
          ),
        );
        joinBtn.disabled = false;
      })
      .catch((err) => gatewayBox.replaceChildren(h('p', { class: 'error' }, `This link's WebRTC settings could not be loaded: ${(err as Error).message}`)));
  }
  setup.append(
    h('h1', {}, 'Commentary Desk for two'),
    h('p', { class: 'muted' }, 'Each commentator has a microphone and headphones of their own. Wear closed headphones: echo cancellation is off.'),
    local?.el ?? '',
    gatewayBox ?? '',
    h(
      'div',
      { class: 'duo-seats' },
      ...link.seats.map((seat, i) =>
        h(
          'fieldset',
          {},
          h('legend', {}, `Commentator ${seat.n} · ${seat.position}`),
          h('label', {}, 'Name', fields[i].name),
          h('label', {}, 'Microphone', fields[i].mic),
          h('label', {}, 'Headphones', fields[i].out),
          camRows[i],
          !seat.line ? h('p', { class: 'muted keys' }, 'No intercom line in this link: talkback is off.') : '',
        ),
      ),
    ),
    'brave' in navigator
      ? h('p', { class: 'error' }, 'You are using Brave, which can send silence instead of your microphone. Use Chrome or Edge, or turn Shields off for this site.')
      : '',
    joinBtn,
    setupError,
    h('a', { class: 'back-link', href: '/producer' }, '← Back to the start page'),
    unitPowerBar(),
  );
  root.replaceChildren(setup);
  syncCam();

  // Remembered devices first; otherwise the unit's names ("RØDECaster Mic 1", "… Chat", "… Main").
  const pick = (devices: MediaDeviceInfo[], current: string, remembered: string, guesses: RegExp[]) =>
    current ||
    (devices.some((d) => d.deviceId === remembered)
      ? remembered
      : (guesses.map((g) => devices.find((d) => g.test(d.label))).find(Boolean)?.deviceId ?? ''));
  const refreshDevices = async () => {
    const mics = await listDevices('audioinput');
    const outs = await listDevices('audiooutput');
    const cams = await listDevices('videoinput');
    fields.forEach((f, i) => {
      fillSelect(f.mic, mics, pick(mics, f.mic.value, store.get(`duo.mic${i + 1}`, ''), MIC_GUESS[i]));
      fillSelect(f.out, outs, pick(outs, f.out.value, store.get(`duo.out${i + 1}`, ''), OUT_GUESS[i]));
      // No guess: the first camera unless another was picked before.
      fillSelect(f.camDev, cams, pick(cams, f.camDev.value, store.get(`duo.camDev${i + 1}`, ''), []));
    });
  };
  const onDeviceChange = () => {
    if (setup.isConnected) void refreshDevices();
    else navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
  };
  navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
  navigator.mediaDevices
    .getUserMedia({ audio: true, video: true })
    .catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
    .then((s) => s.getTracks().forEach((t) => t.stop()))
    .catch(() => undefined)
    .finally(() => void refreshDevices());

  setup.addEventListener('submit', async (e) => {
    e.preventDefault();
    setupError.hidden = true;
    if (fields[0].mic.value && fields[0].mic.value === fields[1].mic.value) {
      setupError.textContent = 'Both commentators have the same microphone. Pick one each (on a commentary unit: RØDECaster Mic 1 and Mic 2).';
      setupError.hidden = false;
      return;
    }
    fields.forEach((f, i) => {
      store.set(`duo.name${i + 1}`, f.name.value.trim());
      store.set(`duo.mic${i + 1}`, f.mic.value);
      store.set(`duo.out${i + 1}`, f.out.value);
      store.set(`duo.cam${i + 1}`, f.cam.checked);
      store.set(`duo.camDev${i + 1}`, f.camDev.value);
    });
    joinBtn.disabled = true;
    joinBtn.textContent = 'Connecting…';
    local?.stop();
    try {
      for (const [i, engine] of engines.entries()) {
        await engine.resume();
        await engine.openMicrophone(fields[i].mic.value || undefined);
        if (fields[i].out.value) await engine.setOutputDevice(fields[i].out.value).catch(() => undefined);
      }
      await goLive(fields.map((f, i) => f.name.value.trim() || `Commentator ${i + 1}`));
    } catch (err) {
      setupError.textContent = (err as Error).message;
      setupError.hidden = false;
      joinBtn.disabled = false;
      joinBtn.textContent = 'Join commentary';
    }
  });

  // ---- Live desk ---------------------------------------------------------
  async function goLive(names: string[]): Promise<void> {
    const srt = local?.configs() ?? [];
    const { el: toastEl, toast } = toaster();
    // The server checks the intercom production, which both links share.
    setCommentatorToken(link.seats[0].token);
    const picture = pictureView({
      waiting:
        link.transport === 'srt'
          ? 'Waiting for the program from the production (SRT)…'
          : link.transport === 'webrtc'
            ? 'Waiting for the incoming stream (WebRTC)…'
            : 'Waiting for program return…',
      toast,
      // EOLPC with a source preview: both hear the source while it is big; with the PGM big,
      // each hears their own return (the program minus themselves).
      onHeard: (stream, view) => seats.forEach((s, i) => s.engine.setProgramReturn(view === 'incoming' ? stream : olReturns[i])),
    });
    const olReturns: (MediaStream | null)[] = [null, null];
    const mediaChip = chip(link.transport === 'srt' ? 'SRT' : link.transport === 'webrtc' ? 'WebRTC' : 'EOLPC');
    const icChip = chip('Intercom');
    const brChip = chip('Companion');
    const deckChip = chip('Stream Deck');
    const leaveBtn = h('button', { class: 'danger', type: 'button' }, 'Leave');
    const diagnostics = h('pre', {}, '…');
    // "Time": a QR code and Finnish time instead of commentator 1's camera (the only camera at a desk for two).
    const timeCheck = h('input', { type: 'checkbox' });
    let timeClock: ServerClock | null = null;
    let timePicture: { track: MediaStreamTrack; stop: () => void } | null = null;
    // Set once the commentaries are published (below).
    let cameraSender: () => RTCRtpSender | undefined = () => undefined;
    let cameraTrack: () => MediaStreamTrack | null = () => null;
    timeCheck.addEventListener('change', async () => {
      const sender = cameraSender();
      if (timeCheck.checked && !timePicture) {
        if (!sender || !cameraTrack()) return toast(`Time needs ${names[0]}’s camera picture: join with "Send camera" ticked.`);
        timeClock ??= serverClock();
        timePicture = makeTimePicture(timeClock);
        await sender.replaceTrack(timePicture.track);
        toast(`Time on: ${names[0]}’s camera picture is replaced by a QR code and Finnish time (HH:MM:SS:ms).`);
      } else if (!timeCheck.checked && timePicture) {
        await sender?.replaceTrack(cameraTrack());
        timePicture.stop();
        timePicture = null;
      }
    });
    const diagnosticsBox = h(
      'details',
      {},
      h('summary', {}, 'Connection details'),
      h('label', { class: 'row' }, picture.clockCheck, 'Show this computer’s clock over the picture (to measure the delay)'),
      h('label', { class: 'row' }, timeCheck, `Time: send a QR code and Finnish time (HH:MM:SS:ms) instead of ${names[0]}’s camera, to measure the picture's delay where it is shown: read it with ${window.location.host}/latency on a phone (or the video-latency app)`),
      diagnostics,
    );
    // One Open Intercom module connection per commentator: ports 12345 and 12346 by default.
    const oiDefault = (k: number) => (k === 0 ? OI_DEFAULT_URL : OI_DEFAULT_URL.replace(/:(\d+)$/, (_, port) => `:${Number(port) + k}`));
    const oiInputs = link.seats.map((_, k) => h('input', { type: 'text', value: store.get(`duo.oiUrl${k + 1}`, oiDefault(k)), spellcheck: 'false' }));
    const oiStatuses = link.seats.map(() => h('p', { class: 'muted keys' }, 'Open Intercom module: connecting…'));
    let decks: { stop: () => void; report: () => void }[] = [];

    // ---- One seat per commentator ----
    // Device profiles applied at this Join, told in one message (a toast shows one at a time).
    const profileNotes: string[] = [];
    const seats =link.seats.map((seatLink, i) => {
      const engine = engines[i];
      const controls = new Controls(engine);
      const homeLine = link.icp && seatLink.line ? seatLink.line : null;
      if (homeLine) engine.update({ armedLines: [homeLine], listenLines: [homeLine] });
      const stateBadge = h('div', { class: 'state-badge' });
      const btn = (label: string, cls: string) => h('button', { class: `ctl ${cls}`, type: 'button' }, label);
      const talkBtn = btn('ON AIR', 'talk');
      const icBtn = btn('INTERCOM', 'intercom');
      const coughBtn = btn('COUGH', 'cough');
      icBtn.disabled = !homeLine;
      const lines: IntercomLines = new IntercomLines({
        engine,
        controls,
        productionId: link.icp,
        homeLine,
        name: names[i],
        toast: (msg) => toast(`${names[i]}: ${msg}`),
        onChange: (what) => {
          if (what === 'chip') return updateIcChip();
          if (what === 'order') lineKeys.build();
          lineKeys.render(engine.getState());
          decks[i]?.report();
        },
      });
      const lineKeys = lineKeysView(lines, controls);
      const meterView = meters(engine);
      const setLevel = (patch: Partial<AudioState>) => {
        engine.update(patch);
        const { programReturnLevel, intercomReturnLevel, duckDb, micLevel, sidetoneLevel, otherLevel, airLimiter, airLowCut } = engine.getState();
        store.set(`duo.levels${seatLink.n}`, { programReturnLevel, intercomReturnLevel, duckDb, micLevel, sidetoneLevel, otherLevel, airLimiter, airLowCut });
      };
      const switches = airSwitches(setLevel);
      const s = engine.getState();
      const sliders = {
        mic: slider('Microphone', 0, 2, 0.01, s.micLevel ?? 1, (v) => setLevel({ micLevel: v })),
        program: slider('Program', 0, 2, 0.01, s.programReturnLevel, (v) => setLevel({ programReturnLevel: v })),
        intercom: slider('Intercom', 0, 2, 0.01, s.intercomReturnLevel, (v) => setLevel({ intercomReturnLevel: v })),
        // Not on the Stream Deck: set once for the sound card (separate USB headsets need them, a RØDECaster not).
        sidetone: slider('Own mic (sidetone)', 0, 1, 0.01, s.sidetoneLevel, (v) => setLevel({ sidetoneLevel: v })),
        other: slider(`Hear ${names[1 - i]}`, 0, 1, 0.01, s.otherLevel ?? 0, (v) => setLevel({ otherLevel: v })),
      };
      // The sound device and its profile: applied once for these devices, later changes stay.
      const devices = () => {
        const mic = fields[i].mic.selectedOptions[0]?.textContent ?? '';
        const headphones = fields[i].out.selectedOptions[0]?.textContent ?? '';
        return { kind: detectKind(mic, headphones), mic, headphones };
      };
      const profile = profileToApply(devices().mic, devices().headphones, true, store.get(`duo.profileKey${seatLink.n}`, ''));
      if (profile) {
        setLevel(profile.levels);
        store.set(`duo.profileKey${seatLink.n}`, profile.key);
        profileNotes.push(`${names[i]}: levels set for a ${KIND_NAMES[profile.kind]}: ${describeProfile(profile.levels, names[1 - i])}.`);
      }
      const audio = audioPanel({
        title: `Audio · ${names[i]}`,
        sliders: [sliders.mic, sliders.program, sliders.intercom, sliders.sidetone, sliders.other, switches.el],
        devices,
        duo: true,
        partner: names[1 - i],
        apply: (levels) => {
          setLevel(levels);
          toast(`${names[i]}: levels set for a ${KIND_NAMES[devices().kind]}: ${describeProfile(levels, names[1 - i])}.`);
        },
      });
      const panel = h(
        'aside',
        { class: `panel seat seat${seatLink.n}` },
        h('h2', {}, names[i], h('span', { class: 'muted' }, ` · ${seatLink.position}`)),
        stateBadge,
        h('div', { class: 'ctl-grid' }, talkBtn, icBtn, coughBtn),
        meterView.el,
        audio.button,
        audio.dialog,
        h('div', {}, h('h3', {}, 'Intercom'), lineKeys.el),
      );
      const render = (st: AudioState) => {
        const mode = modeOf(st);
        stateBadge.className = `state-badge ${st.cough ? 'cough' : mode}`;
        stateBadge.textContent = st.cough
          ? 'COUGH — MIC CUT'
          : mode === 'talk'
            ? 'ON AIR'
            : mode === 'intercom'
              ? `INTERCOM → ${st.talkLines.map((id) => lines.label(id)).join(', ')}`
              : 'OFF AIR';
        talkBtn.classList.toggle('active', st.programOn);
        // Dimmed while INTERCOM or COUGH holds the mic off air.
        talkBtn.classList.toggle('paused', isOnAirPaused(st));
        icBtn.classList.toggle('active', controls.intercomOn);
        coughBtn.classList.toggle('active', st.cough);
        // Levels set from the Stream Deck's knobs move the sliders too.
        const lv = levelsOf(st);
        const follow = (sl: { input: HTMLInputElement }, v: number | undefined) => document.activeElement !== sl.input && (sl.input.value = String(v));
        follow(sliders.mic, lv.micLevel);
        follow(sliders.program, lv.programReturnLevel);
        follow(sliders.intercom, lv.intercomReturnLevel);
        follow(sliders.sidetone, lv.sidetoneLevel);
        follow(sliders.other, lv.otherLevel);
        switches.sync(st);
        lineKeys.render(st);
      };
      engine.onChange(render);
      render(engine.getState());
      talkBtn.addEventListener('click', () => controls.run('talk/toggle'));
      tapHold(icBtn, controls, 'intercom');
      tapHold(coughBtn, controls, 'cough');
      return { link: seatLink, name: names[i], engine, controls, lines, panel, meterView, homeLine, setLevel, devices, programState: 'starting', guest: null as EolpcGuest | null };
    });

    if (profileNotes.length) toast(`${profileNotes.join(' ')} Change them under Audio.`);
    // Each commentator can hear the other (their mic after level and COUGH), at their own "other" level.
    seats.forEach((seat, i) => seat.engine.setOtherMic(seats[1 - i].engine.micOut.stream));

    const updateIcChip = () => {
      const chips = seats.map((s) => s.lines.chip());
      const bad = chips.some((c) => c.ok === false);
      const any = chips.some((c) => c.ok !== null);
      setChip(icChip, any ? !bad : null, chips.map((c, i) => `${seats[i].name}: ${c.title}`).join(' · '));
    };

    const desk = h(
      'div',
      { class: 'desk duo' },
      h(
        'header',
        {},
        h('strong', {}, names.join(' & ')),
        h('div', { class: 'chips' }, mediaChip, icChip, brChip, deckChip),
        leaveBtn,
      ),
      seats[0].panel,
      h(
        'div',
        { class: 'duo-middle' },
        picture.section,
        h(
          'div',
          { class: 'duo-details' },
          h(
            'details',
            {},
            h('summary', {}, 'Stream Deck (Companion)'),
            h(
              'p',
              { class: 'muted keys' },
              'With companion/commentary-decks.companionconfig imported once (Companion pages 90–98): Companion’s "Eyevinn: Open Intercom" module once per commentator. The deck shows the lines each commentator listens to, three at a time (▲ ▼ page through them).',
            ),
            ...oiInputs.flatMap((input, k) => [h('label', {}, `${names[k]}: Open Intercom module address`, input), oiStatuses[k]]),
            deckLayoutPicker('duo'),
          ),
          diagnosticsBox,
        ),
      ),
      seats[1].panel,
      toastEl,
    );
    root.replaceChildren(desk);
    // One panel under the picture open at a time: the box is short.
    const panels = [...desk.querySelectorAll<HTMLDetailsElement>('.duo-details details')];
    panels.forEach((d) => d.addEventListener('toggle', () => d.open && panels.forEach((o) => o !== d && (o.open = false))));
    setChip(mediaChip, false, 'connecting');
    setChip(brChip, false, 'connecting');

    // ---- Stream Deck: one module connection per commentator ----
    const deckStatus: Record<OiStatus, string> = {
      connecting: 'connecting… (is Companion running with the module?)',
      connected: 'connected. The Stream Deck controls this commentator.',
      busy: 'another browser is connected to it (e.g. the Open Intercom web app). Close it there; this page keeps trying.',
      off: 'not connected; trying again.',
    };
    const deckState: OiStatus[] = seats.map(() => 'connecting');
    const startDeck = (k: number) =>
      connectOpenIntercomSeat({
        url: oiInputs[k].value.trim() || oiDefault(k),
        name: seats[k].name,
        engine: seats[k].engine,
        controls: seats[k].controls,
        lines: () => seats[k].lines.oiLines(),
        productionName: srt[0]?.production ?? '',
        onStatus: (status, detail) => {
          deckState[k] = status;
          oiStatuses[k].textContent = `Open Intercom module: ${deckStatus[status]}${detail ? ` (${detail})` : ''}`;
          oiStatuses[k].className = status === 'connected' ? 'ok keys' : status === 'busy' ? 'error keys' : 'muted keys';
          setChip(
            deckChip,
            deckState.every((x) => x === 'connected') ? true : deckState.includes('busy') ? false : null,
            deckState.map((x, j) => `${seats[j].name}: ${deckStatus[x]}`).join(' · '),
          );
        },
      });
    decks = seats.map((_, k) => startDeck(k));
    oiInputs.forEach((input, k) =>
      input.addEventListener('change', () => {
        store.set(`duo.oiUrl${k + 1}`, input.value.trim() || oiDefault(k));
        decks[k].stop();
        decks[k] = startDeck(k);
      }),
    );

    // Program and commentary connections per commentator, for the producer's connection health;
    // set once they are opened (below). The incoming stream is shared, the commentary each one's own.
    let mediaHealth: (i: number) => Promise<LinkHealth[]> = async () => [];
    let lc: LocalCommentary | null = null;

    // ---- The production's bridge: one channel per position ----
    let onProducerStop = () => {};
    const bridgeOk = seats.map(() => false);
    const bridges = seats.map((seat, i) => {
      const url = new URL(window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = `?ct=${encodeURIComponent(seat.link.token)}`;
      url.hash = '';
      return connectBridge(
        url.toString(),
        seat.link.position,
        seat.controls,
        seat.engine,
        (ok) => {
          bridgeOk[i] = ok;
          setChip(brChip, bridgeOk.every(Boolean), bridgeOk.map((b, k) => `${seats[k].name}: ${b ? 'connected' : 'not connected'}`).join(' · '));
        },
        () => ({ program: seat.programState, transport: link.transport }),
        () => onProducerStop(),
        {
          info: () => ({
            name: seat.name,
            ...seat.devices(),
            duo: true,
            partner: seats[1 - i].name,
          }),
          onSet: (patch) => {
            seat.setLevel(patch);
            toast(`The producer set ${seat.name}'s ${describePatch(patch)}.`);
          },
          onCommand: (command) => {
            if (command === 'mode/off') toast(`The producer took ${seat.name} off air.`);
            if (command === 'cough/down') toast(`The producer is holding ${seat.name}'s cough: the microphone is cut.`);
          },
          health: async () => ({
            links: [...(await mediaHealth(i)), ...(await seat.lines.health()), deckHealth('Stream Deck', deckState[i])],
            cpu: lc?.lastStats?.cpu ?? undefined,
          }),
        },
      );
    });
    const setProgramState = (i: number, state: string) => {
      if (seats[i].programState === state) return;
      seats[i].programState = state;
      bridges[i].report();
    };

    // ---- Program and commentary ----
    const showPicture = (stream: MediaStream | null) => {
      picture.video.srcObject = stream;
      picture.programMsg.hidden = !!stream && stream.getVideoTracks().length > 0;
    };
    // Commentator 1's camera, if ticked (the row is hidden for commentator 2).
    const cameras = await Promise.all(
      fields.map(async (f, i) => {
        if (!f.cam.checked || camRows[i].hidden) return undefined;
        return navigator.mediaDevices
          .getUserMedia({ video: { deviceId: f.camDev.value ? { exact: f.camDev.value } : undefined, width: 1280, height: 720, frameRate: 30 } })
          .catch(() => {
            toast(`${names[i]}: camera unavailable — sending audio only.`);
            return undefined;
          });
      }),
    );
    const publishStream = (i: number) =>
      new MediaStream([...seats[i].engine.programSend.stream.getAudioTracks(), ...(cameras[i]?.getVideoTracks() ?? [])]);
    // WebRTC gateway: one session per commentator; only commentator 1's plays the incoming stream and the PGM.
    const gateways = gatewayConfigs?.map((cfg, i) => new GatewayCommentary(cfg, { commentaryOnly: i > 0 })) ?? [];
    // Commentator 1's camera on the way out, for the Time picture.
    cameraTrack = () => cameras[0]?.getVideoTracks()[0] ?? null;
    cameraSender = () =>
      (lc ? lc.publishConnection : gateways.length ? gateways[0].publishConnection : seats[0].guest?.publishConnection)
        ?.getSenders()
        .find((s) => s.track?.kind === 'video' || (timePicture && s.track === timePicture.track));
    if (gateways.length) {
      // A republished commentary has a new camera sender: keep the Time picture on it.
      gateways[0].onRepublish = (pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (timePicture && sender) void sender.replaceTrack(timePicture.track);
      };
      const onReturn = (stream: MediaStream | null) => {
        showPicture(stream);
        if (!gateways[0].hasPgm) picture.pipVideo.srcObject = stream;
        seats.forEach((s) => s.engine.setProgramReturn(stream));
      };
      for (const [i, gw] of gateways.entries()) {
        await gw.connect(publishStream(i), i === 0 ? onReturn : () => {}, i === 0 ? (stream) => (picture.pipVideo.srcObject = stream) : undefined);
      }
      setChip(mediaChip, null, 'connecting');
    } else if (link.transport === 'srt') {
      // One session: the program once, each commentary to its own SRT output.
      lc = new LocalCommentary(srt[0], !!cameras[0], srt[1].output, !!cameras[1]);
      await lc.connect(
        publishStream(0),
        (stream) => {
          showPicture(stream);
          if (!lc?.hasPgm) picture.pipVideo.srcObject = stream;
          seats.forEach((s) => s.engine.setProgramReturn(stream));
        },
        (stream) => (picture.pipVideo.srcObject = stream),
        publishStream(1),
      );
      setChip(mediaChip, null, 'connecting');
    } else {
      // EOLPC: a guest each, each hearing the program minus themselves.
      for (const [i, seat] of seats.entries()) {
        seat.guest = new EolpcGuest(seat.link.invite, seat.link.inviteToken, seat.link.token);
        // Commentator 1's return is the PGM on screen, and their guest opens the source's undelayed preview.
        const join = await seat.guest.connect(
          publishStream(i),
          (stream) => {
            setProgramState(i, stream ? 'running' : 'starting');
            olReturns[i] = stream;
            if (i === 0) picture.setFeeds({ pgm: stream });
            else if (picture.view() === 'pgm') seat.engine.setProgramReturn(stream);
          },
          i === 0 ? { input: link.sourceInput, onStream: (stream) => picture.setFeeds({ incoming: stream }) } : undefined,
        );
        if (i === 0 && seat.guest.previewPlaying) {
          toast(`Incoming stream: ${seat.guest.previewPlaying.label}, undelayed, with its sound. The PGM is the picture-in-picture (PiP or P to show it).`);
        }
        if (!join.whipUrl) toast(`${seat.name}: this slot is return-only, so EOLPC is not taking this commentary.`);
        if (i === 0 && !join.feeds?.length) picture.programMsg.textContent = 'No return feed yet — the production may not be live.';
        let lastMuted = !isOnAir(seat.engine.getState());
        void seat.guest.reportMute(lastMuted);
        seat.engine.onChange((st) => {
          const muted = !isOnAir(st);
          if (muted === lastMuted) return;
          lastMuted = muted;
          void seat.guest?.reportMute(muted);
        });
      }
      setChip(mediaChip, true, 'publishing');
    }

    mediaHealth = async (i) => {
      if (gateways.length) {
        const g = gateways[0];
        return Promise.all([
          gatewayHealth('Incoming stream (WebRTC)', g.status('program'), g.connection('program')),
          ...(g.hasPgm ? [gatewayHealth('PGM (WebRTC)', g.status('pgm'), g.connection('pgm'))] : []),
          gatewayHealth('Commentary out (WebRTC)', gateways[i].status('commentary'), gateways[i].connection('commentary')),
        ]);
      }
      if (lc) {
        const s = lc.lastStats;
        return [
          srtHealth('Incoming stream (SRT)', s?.program),
          ...(s?.pgm ? [srtHealth('PGM (SRT)', s.pgm)] : []),
          srtHealth('Commentary out (SRT)', i === 0 ? s?.commentary : s?.commentary2),
        ];
      }
      const guest = seats[i].guest;
      return Promise.all([
        webrtcHealth('Commentary to EOLPC', guest?.publishConnection),
        // One incoming stream for the desk (the input's preview, opened by commentator 1's guest); the return is each one's PGM.
        ...(seats[0].guest?.previewConnection
          ? [webrtcHealth('Incoming stream from EOLPC', seats[0].guest.previewConnection), webrtcHealth('PGM from EOLPC', guest?.returnConnection)]
          : [webrtcHealth('Program from EOLPC', guest?.returnConnection)]),
      ]);
    };

    // Local SRT: the program and both commentaries on the chip.
    const localTimer = lc
      ? window.setInterval(() => {
          const s = lc?.lastStats;
          if (!s) return;
          seats.forEach((_, i) => setProgramState(i, s.program.state));
          const outs = [s.commentary, s.commentary2].filter(Boolean).map((p) => p!.state);
          const states = [s.program.state, ...outs];
          setChip(
            mediaChip,
            states.every((x) => x === 'running') ? true : states.some((x) => x === 'reconnecting' || x === 'stalled') ? false : null,
            `incoming ${s.program.state}${s.pgm ? `, PGM ${s.pgm.state}` : ''}, ${names[0]} ${s.commentary.state}, ${names[1]} ${s.commentary2?.state ?? '?'}`,
          );
          if (s.program.state !== 'running' && !picture.video.srcObject) {
            picture.programMsg.hidden = false;
            picture.programMsg.textContent = s.program.state === 'reconnecting' ? `Incoming stream SRT: trying again… ${s.program.error ?? ''}` : 'Waiting for the incoming stream from the production (SRT)…';
          }
        }, 1000)
      : undefined;

    // WebRTC gateway: the incoming stream, the PGM and both commentaries on the chip.
    const legs: [string, GatewayCommentary, LegName][] = gateways.length
      ? [
          ['incoming', gateways[0], 'program'],
          ...(gateways[0].hasPgm ? [['PGM', gateways[0], 'pgm'] as [string, GatewayCommentary, LegName]] : []),
          ...gateways.map((gw, i) => [names[i], gw, 'commentary'] as [string, GatewayCommentary, LegName]),
        ]
      : [];
    const gatewayTimer = gateways.length
      ? window.setInterval(() => {
          const program = gateways[0].status('program');
          seats.forEach((_, i) => setProgramState(i, program.state));
          const states = legs.map(([, gw, l]) => gw.status(l).state);
          setChip(
            mediaChip,
            states.every((x) => x === 'running') ? true : states.includes('reconnecting') ? false : null,
            legs.map(([what, gw, l]) => `${what} ${gw.status(l).state}`).join(', '),
          );
          if (program.state !== 'running' && !picture.video.srcObject) {
            picture.programMsg.hidden = false;
            picture.programMsg.textContent = program.error ? `Incoming stream: ${program.error}. Trying again…` : 'Waiting for the incoming stream (WebRTC)…';
          }
        }, 1000)
      : undefined;

    // ---- Intercom: each commentator on their own lines ----
    for (const seat of seats) {
      if (!seat.homeLine) continue;
      try {
        await seat.lines.start();
      } catch (err) {
        setChip(icChip, false, String(err));
        toast(`${seat.name}, intercom: ${(err as Error).message}`);
      }
    }

    // ---- Connection details (only measured while open) ----
    const diagTimer = window.setInterval(async () => {
      if (!diagnosticsBox.open) return;
      const rows: string[] = [];
      for (const seat of seats) {
        rows.push(`— ${seat.name} (${seat.link.position})`);
        const lineRows = await seat.lines.diagnostics(seat.engine.getState());
        rows.push(...(lineRows.length ? lineRows : [seat.homeLine ? 'Intercom: joining…' : 'Intercom: no line in this link']));
        if (seat.guest) rows.push(`EOLPC send: ${seat.guest.publishConnection?.connectionState ?? 'not connected'}`);
      }
      const ls = lc?.lastStats;
      if (lc) {
        rows.push(
          `— Local commentary (${ls?.encoder ?? '?'}, preview ${ls?.preview ?? '?'}, CPU ${ls?.cpu ?? '?'} %)`,
          ls ? describeProcess(`Incoming stream SRT in ${ls.input}`, ls.program) : 'Incoming stream: …',
          ...(ls?.pgm ? [describeProcess(`PGM SRT in ${ls.pgmInput ?? ''} (picture-in-picture)`, ls.pgm)] : []),
          ls ? describeProcess(`${names[0]}: commentary SRT out ${ls.output}`, ls.commentary) : `${names[0]}: …`,
          ls?.commentary2 ? describeProcess(`${names[1]}: commentary SRT out ${ls.output2 ?? ''}`, ls.commentary2) : `${names[1]}: …`,
        );
      }
      if (gateways.length && gatewayConfigs) {
        const describeLeg = (what: string, gw: GatewayCommentary, name: LegName) => {
          const s = gw.status(name);
          return `${what}: ${s.state}${s.error && s.state !== 'running' ? ` (${s.error})` : ''}${s.reconnects ? `, reconnects ${s.reconnects}` : ''}`;
        };
        const cfg = gatewayConfigs;
        rows.push(
          '— WebRTC gateway',
          describeLeg(`Incoming stream WHEP from ${hostOf(cfg[0].input.url)}`, gateways[0], 'program'),
          ...(gateways[0].hasPgm && cfg[0].pgm ? [describeLeg(`PGM WHEP from ${hostOf(cfg[0].pgm.url)} (picture-in-picture)`, gateways[0], 'pgm')] : []),
          ...gateways.map((gw, i) => describeLeg(`${names[i]}: commentary WHIP to ${cfg[i].output.url}`, gw, 'commentary')),
        );
      }
      diagnostics.textContent = rows.join('\n');
    }, 2000);

    // ---- Leave ----
    let left = false;
    const leave = async () => {
      if (left) return;
      left = true;
      bridges.forEach((b) => b.stop());
      decks.forEach((d) => d.stop());
      window.clearInterval(diagTimer);
      window.clearInterval(localTimer);
      window.clearInterval(gatewayTimer);
      picture.stop();
      seats.forEach((s) => s.meterView.stop());
      cameras.forEach((c) => c?.getTracks().forEach((t) => t.stop()));
      timePicture?.stop();
      timeClock?.stop();
      await Promise.all([lc?.leave(), ...gateways.map((gw) => gw.leave()), ...seats.map((s) => s.guest?.leave()), ...seats.map((s) => s.lines.stop())]);
    };
    leaveBtn.addEventListener('click', async () => {
      leaveBtn.disabled = true;
      await leave();
      window.location.assign('/producer');
    });
    onProducerStop = async () => {
      if (left) return;
      leaveBtn.disabled = true;
      await leave();
      root.replaceChildren(stoppedCard(!!lc));
    };
    window.addEventListener('pagehide', () => void leave());
  }
}
