// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { AudioEngine, isOnAir, isOnAirPaused, modeOf, type AudioState } from './audio-engine';
import { OI_DEFAULT_URL, connectOpenIntercomModule, type OiStatus } from './companion-oi';
import { deckHealth, gatewayHealth, srtHealth, webrtcHealth, type LinkHealth } from './health';
import { Controls, bindKeyboard, connectBridge } from './controls';
import { deckLayoutPicker } from './deck-layout';
import { chip, describeProcess, meters, setChip, slider, stoppedCard, tapHold, toaster } from './desk-ui';
import { mountDuo } from './duo';
import { GatewayCommentary, fetchWebrtcConfig, hostOf, type LegName, type WebrtcConfig } from './gateway';
import { setCommentatorToken } from './intercom';
import { IntercomLines } from './intercom-lines';
import { describePatch, levelsOf } from './levels';
import { airSwitches, audioPanel } from './audio-panel';
import { describeProfile, detectKind, KIND_NAMES, profileToApply } from './devices';
import { lineKeysView } from './line-keys';
import { LocalCommentary, type SrtConfig } from './local';
import { localSetup } from './local-setup';
import { EolpcGuest, parseJoinUrl, type ReturnMode } from './eolpc';
import { clockText, pictureView } from './picture';
import { makeTimePicture, serverClock, type ServerClock } from './time-picture';
import { unitPowerBar } from './unit-power';
import { fillSelect, h, listDevices, store } from './util';

/**
 * Link format (built by the producer page):
 *   /?invite=<eolpcInviteId>&icp=<intercomProductionId>&icl=<lineId>&name=<name>&pos=<position>
 *     #t=<eolpcInviteToken>&c=<commentatorToken>
 * or, for a local SRT production (program and commentary through Local
 * commentary on this computer instead of EOLPC):
 *   /?local=1&icp=…&icl=…&name=…&pos=…#c=<commentatorToken>
 * or, for a WebRTC gateway production (program and commentary straight
 * between this page and a remote WHIP/WHEP gateway, see gateway.ts):
 *   /?webrtc=1&icp=…&icl=…&name=…&pos=…#c=<commentatorToken>
 * or, for two commentators at one computer, duo=1 and a second set (duo.ts).
 * Tokens live in the fragment so they never reach server or proxy logs.
 * icl is the commentator's own ("home") intercom line. An EOLPC link may
 * have src=<mixerInput>: the input whose undelayed preview to watch.
 */
interface LinkParams {
  inviteId?: string;
  token?: string;
  /** EOLPC: the program input, to pick its commentator preview. */
  sourceInput?: string;
  commentatorToken: string;
  intercomProduction?: string;
  intercomLine?: string;
  name: string;
  position: string;
  local: boolean;
  gateway: boolean;
}

function readLink(): LinkParams {
  const q = new URLSearchParams(window.location.search);
  const hash = window.location.hash.replace(/^#/, '');
  const frag = new URLSearchParams(hash.includes('=') ? hash : '');
  return {
    inviteId: q.get('invite') ?? undefined,
    sourceInput: q.get('src') ?? undefined,
    token: (hash.includes('=') ? frag.get('t') : hash) || undefined,
    commentatorToken: frag.get('c') ?? '',
    intercomProduction: q.get('icp') ?? undefined,
    intercomLine: q.get('icl') ?? undefined,
    name: q.get('name') ?? store.get('name', ''),
    position: q.get('pos') ?? 'default',
    local: q.get('local') === '1',
    gateway: q.get('webrtc') === '1',
  };
}

/**
 * Test picture for measuring the picture's delay: 1280×720 at 25 fps with this
 * computer's clock, white for 150 ms from every 10th second (with the test tone's beep).
 */
function makeTestPicture(): { track: MediaStreamTrack; stop: () => void } {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const g = canvas.getContext('2d')!;
  const draw = () => {
    const now = Date.now();
    const flash = now % 10_000 < 150;
    g.fillStyle = flash ? '#fff' : '#111';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = flash ? '#000' : '#eee';
    g.font = 'bold 120px monospace';
    g.textAlign = 'center';
    g.fillText(clockText(new Date(now)), canvas.width / 2, canvas.height / 2 + 40);
  };
  draw();
  const timer = window.setInterval(draw, 20);
  const track = canvas.captureStream(25).getVideoTracks()[0];
  return {
    track,
    stop: () => {
      window.clearInterval(timer);
      track.stop();
    },
  };
}

export function mountCommentator(root: HTMLElement): void {
  // Two commentators at one computer: a page of its own.
  if (new URLSearchParams(window.location.search).get('duo') === '1') return mountDuo(root);

  const link = readLink();
  const engine = new AudioEngine();
  const savedLevels = store.get<Partial<AudioState>>('levels', {});
  engine.update({
    programReturnLevel: savedLevels.programReturnLevel ?? 1,
    intercomReturnLevel: savedLevels.intercomReturnLevel ?? 1,
    sidetoneLevel: savedLevels.sidetoneLevel ?? 0,
    duckDb: savedLevels.duckDb ?? -15,
    micLevel: savedLevels.micLevel ?? 1,
    airLimiter: savedLevels.airLimiter ?? true,
    airLowCut: savedLevels.airLowCut ?? true,
  });

  // ---- Setup screen ------------------------------------------------------
  const nameInput = h('input', { type: 'text', value: link.name, placeholder: 'Your name', required: true });
  const joinUrlInput = h('input', {
    type: 'url',
    placeholder: 'Paste EOLPC guest link (https://…/guest/…#…)',
  });
  const micSelect = h('select');
  const outSelect = h('select');
  const camCheck = h('input', { type: 'checkbox' });
  camCheck.checked = store.get('camera', false);
  const joinBtn = h('button', { class: 'primary big', type: 'submit' }, 'Join commentary');
  const setupError = h('p', { class: 'error', hidden: true });

  const needsJoinUrl = !link.local && !link.gateway && (!link.inviteId || !link.token);
  const camSelect = h('select');
  const syncCam = () => (camSelect.disabled = !camCheck.checked);
  camCheck.addEventListener('change', syncCam);
  syncCam();
  // Hidden for a production that sends no picture.
  const camLabel = h(
    'div',
    { class: 'cam-row' },
    h('label', { class: 'row' }, camCheck, link.local || link.gateway ? 'Send camera to the production' : 'Send camera to the studio'),
    h('label', {}, 'Camera', camSelect),
  );
  // WebRTC gateway: where the program comes from and the commentary goes.
  const gatewayBox = link.gateway ? h('div', { class: 'local-box' }, h('p', { class: 'muted' }, 'Loading the production’s WebRTC settings…')) : null;
  const setup = h('form', { class: 'setup card' });

  // ---- Local SRT: settings from the server, Local commentary on this computer ----
  const local = link.local
    ? localSetup({
        tokens: [link.commentatorToken],
        isActive: () => setup.isConnected,
        onChange: () => {
          const cfg = local?.configs()[0];
          if (cfg) camLabel.hidden = cfg.video !== 'webcam';
          joinBtn.disabled = !local?.ready();
        },
      })
    : null;
  if (local) joinBtn.disabled = true;

  setup.append(
    h('h1', {}, 'Commentary Desk'),
    h('p', { class: 'muted' }, `Position: ${link.position}. Wear closed headphones: echo cancellation is off.`),
    local?.el ?? '',
    gatewayBox ?? '',
    h('label', {}, 'Name', nameInput),
    needsJoinUrl ? h('label', {}, 'EOLPC guest link', joinUrlInput) : '',
    h('label', {}, 'Microphone', micSelect),
    h('label', {}, 'Headphones', outSelect),
    camLabel,
    !link.intercomProduction ? h('p', { class: 'muted' }, 'No intercom line in this link: talkback is disabled.') : '',
    // Brave's Shields can hand pages a silent microphone.
    'brave' in navigator
      ? h('p', { class: 'error' }, 'You are using Brave, which can send silence instead of your microphone. Use Chrome or Edge, or turn Shields off for this site.')
      : '',
    joinBtn,
    setupError,
    // A unit's kiosk has no address bar: this is the way out of a wrong link.
    h('a', { class: 'back-link', href: '/producer' }, '← Back to the start page'),
    unitPowerBar(),
  );
  root.replaceChildren(setup);

  // ---- WebRTC gateway: settings from the server; the page connects by itself ----
  let webrtcConfig: WebrtcConfig | null = null;
  if (link.gateway && gatewayBox) {
    joinBtn.disabled = true;
    fetchWebrtcConfig(link.commentatorToken)
      .then((cfg) => {
        webrtcConfig = cfg;
        camLabel.hidden = cfg.video !== 'webcam';
        gatewayBox.replaceChildren(
          h(
            'p',
            { class: 'muted keys' },
            `${cfg.production}: incoming stream from ${hostOf(cfg.input.url)}${cfg.pgm ? `, PGM from ${hostOf(cfg.pgm.url)}` : ''}, commentary to ${hostOf(cfg.output.url)} (WebRTC, nothing to install).`,
          ),
        );
        joinBtn.disabled = false;
      })
      .catch((err) =>
        gatewayBox.replaceChildren(h('p', { class: 'error' }, `This link's WebRTC settings could not be loaded: ${(err as Error).message}`)),
      );
  }

  const refreshDevices = async () => {
    // Keep what is picked on the page; fall back to the remembered device.
    fillSelect(micSelect, await listDevices('audioinput'), micSelect.value || store.get('mic', ''));
    fillSelect(outSelect, await listDevices('audiooutput'), outSelect.value || store.get('out', ''));
    fillSelect(camSelect, await listDevices('videoinput'), camSelect.value || store.get('cameraDevice', ''));
  };
  // A headset plugged in after the page opened appears without a reload.
  const onDeviceChange = () => {
    if (setup.isConnected) void refreshDevices();
    else navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
  };
  navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
  // Labels are only exposed after a permission grant, so ask once up front (camera too, for its
  // names; microphone only if there is no camera or it is refused).
  navigator.mediaDevices
    .getUserMedia({ audio: true, video: true })
    .catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
    .then((s) => s.getTracks().forEach((t) => t.stop()))
    .catch(() => undefined)
    .finally(() => void refreshDevices());

  setup.addEventListener('submit', async (e) => {
    e.preventDefault();
    setupError.hidden = true;
    let inviteId = link.inviteId;
    let token = link.token;
    if (needsJoinUrl) {
      const parsed = parseJoinUrl(joinUrlInput.value.trim());
      if (!parsed) {
        setupError.textContent = 'That does not look like an EOLPC guest link.';
        setupError.hidden = false;
        return;
      }
      ({ inviteId, token } = parsed);
    }
    store.set('name', nameInput.value.trim());
    store.set('mic', micSelect.value);
    store.set('out', outSelect.value);
    store.set('camera', camCheck.checked);
    store.set('cameraDevice', camSelect.value);
    joinBtn.disabled = true;
    joinBtn.textContent = 'Connecting…';
    local?.stop();
    try {
      await engine.resume();
      await engine.openMicrophone(micSelect.value || undefined);
      if (outSelect.value) await engine.setOutputDevice(outSelect.value).catch(() => undefined);
      await goLive({
        ...link,
        inviteId: inviteId ?? '',
        token: token ?? '',
        name: nameInput.value.trim() || 'Commentator',
        camera: camCheck.checked && !camLabel.hidden,
        cameraId: camSelect.value,
        srt: local?.configs()[0] ?? null,
        gw: webrtcConfig,
      });
    } catch (err) {
      setupError.textContent = (err as Error).message;
      setupError.hidden = false;
      joinBtn.disabled = false;
      joinBtn.textContent = 'Join commentary';
    }
  });

  // ---- Live desk ---------------------------------------------------------
  async function goLive(
    cfg: LinkParams & { inviteId: string; token: string; camera: boolean; cameraId: string; srt: SrtConfig | null; gw: WebrtcConfig | null },
  ): Promise<void> {
    const controls = new Controls(engine);
    // Program and commentary go through EOLPC, through Local commentary (SRT), or to a WebRTC gateway.
    const local = cfg.local && cfg.srt ? new LocalCommentary(cfg.srt, cfg.camera) : null;
    const gateway = cfg.gateway && cfg.gw ? new GatewayCommentary(cfg.gw) : null;
    const guest = local || gateway ? null : new EolpcGuest(cfg.inviteId, cfg.token, cfg.commentatorToken);
    setCommentatorToken(cfg.commentatorToken);
    const homeLine = cfg.intercomProduction && cfg.intercomLine ? cfg.intercomLine : null;
    // Start by hearing, and talking to, your own line.
    if (homeLine) engine.update({ armedLines: [homeLine], listenLines: [homeLine] });

    const { el: toastEl, toast } = toaster();
    // ---- The picture: big picture, the PGM as picture-in-picture, fullscreen ----
    // Local SRT or a gateway with a PGM feed: the incoming stream big, the PGM small (silent).
    // EOLPC with a source preview: the source and the PGM, either one big (setFeeds).
    // Otherwise both show the program.
    const picture = pictureView({
      waiting: local ? 'Waiting for the program from the production (SRT)…' : gateway ? 'Waiting for the incoming stream (WebRTC)…' : 'Waiting for program return…',
      toast,
      onHeard: (stream) => onProgram(stream),
    });
    const { video, pipVideo, programMsg, clockCheck } = picture;

    const stateBadge = h('div', { class: 'state-badge' });
    const btn = (label: string, cls: string) => h('button', { class: `ctl ${cls}`, type: 'button' }, label);
    const talkBtn = btn('TALK', 'talk');
    const icBtn = btn('INTERCOM', 'intercom');
    const coughBtn = btn('COUGH', 'cough');
    icBtn.disabled = !homeLine;
    const icTargets = h('p', { class: 'muted keys ic-targets' });

    const olChip = chip(local ? 'SRT' : gateway ? 'WebRTC' : 'EOLPC');
    const icChip = chip('Intercom');
    const brChip = chip('Companion');
    const meterView = meters(engine);

    const s = engine.getState();
    const setLevel = (patch: Partial<AudioState>) => {
      engine.update(patch);
      const { programReturnLevel, intercomReturnLevel, sidetoneLevel, duckDb, micLevel, airLimiter, airLowCut } = engine.getState();
      store.set('levels', { programReturnLevel, intercomReturnLevel, sidetoneLevel, duckDb, micLevel, airLimiter, airLowCut });
    };
    const switches = airSwitches(setLevel);
    switches.sync(s);
    const levelSliders = {
      micLevel: slider('Microphone', 0, 2, 0.01, s.micLevel ?? 1, (v) => setLevel({ micLevel: v })),
      programReturnLevel: slider('Program return', 0, 2, 0.01, s.programReturnLevel, (v) => setLevel({ programReturnLevel: v })),
      intercomReturnLevel: slider('Intercom return', 0, 2, 0.01, s.intercomReturnLevel, (v) => setLevel({ intercomReturnLevel: v })),
      sidetoneLevel: slider('Sidetone (own mic)', 0, 1, 0.01, s.sidetoneLevel, (v) => setLevel({ sidetoneLevel: v })),
      duckDb: slider('Program duck in INTERCOM (dB)', -40, 0, 1, s.duckDb, (v) => setLevel({ duckDb: v })),
    };
    // Levels changed elsewhere (the producer's Control) move the sliders too, unless being dragged here.
    engine.onChange((st) => {
      for (const [key, sl] of Object.entries(levelSliders) as [keyof typeof levelSliders, (typeof levelSliders)['micLevel']][]) {
        if (document.activeElement !== sl.input) sl.input.value = String(levelsOf(st)[key]);
      }
      switches.sync(st);
    });
    // The sound device and its profile: applied once for these devices, later changes stay.
    const devices = () => {
      const mic = micSelect.selectedOptions[0]?.textContent ?? '';
      const headphones = outSelect.selectedOptions[0]?.textContent ?? '';
      return { kind: detectKind(mic, headphones), mic, headphones };
    };
    const profile = profileToApply(devices().mic, devices().headphones, false, store.get('profileKey', ''));
    if (profile) {
      setLevel(profile.levels);
      store.set('profileKey', profile.key);
      toast(`Levels set for a ${KIND_NAMES[profile.kind]}: ${describeProfile(profile.levels)}. Change them under Audio.`);
    }

    const returnSelect = h(
      'select',
      {},
      h('option', { value: 'program-minus' }, 'Program minus me (recommended)'),
      h('option', { value: 'program' }, 'Full program (you hear yourself delayed)'),
    );
    returnSelect.addEventListener('change', () => {
      guest?.setReturnMode(returnSelect.value as ReturnMode).catch((err) => toast((err as Error).message));
    });
    // With local SRT or a WebRTC gateway the production decides what it sends back.
    const returnLabel = h('label', { hidden: !!local || !!gateway }, 'I hear', returnSelect);
    const audio = audioPanel({
      title: 'Audio',
      sliders: [...Object.values(levelSliders), returnLabel, switches.el],
      devices,
      duo: false,
      apply: (levels) => {
        setLevel(levels);
        toast(`Levels set for a ${KIND_NAMES[devices().kind]}: ${describeProfile(levels)}.`);
      },
    });

    // Stream Deck through Companion's Open Intercom module (companion-oi.ts).
    const oiInput = h('input', { type: 'text', value: store.get('oiUrl', OI_DEFAULT_URL), spellcheck: 'false' });
    const oiStatus = h('p', { class: 'muted keys' }, 'Open Intercom module: connecting…');
    const companionUrls = h('pre', {}, 'Loading…');
    const diagnostics = h('pre', {}, '…');
    // A beep on every 10th second instead of the mic, and a test picture flashing
    // white at the same moments instead of the camera: the receiver can time both.
    // "Time": a QR code and HH:MM:SS:ms of Finnish time instead of the camera, for the
    // video-latency app. Time wins over the test picture when both are ticked.
    // "Loopback": the incoming stream as received here goes back instead of the mic (and the camera),
    // so the production can compare what it sends with what returns. Wins over the other pictures.
    const toneCheck = h('input', { type: 'checkbox' });
    const timeCheck = h('input', { type: 'checkbox' });
    const loopCheck = h('input', { type: 'checkbox' });
    let timeClock: ServerClock | null = null;
    // The incoming stream now playing (set by onReturn below), for the loopback.
    let programStream: MediaStream | null = null;
    let outPicture: { kind: 'tone' | 'time' | 'loop'; track: MediaStreamTrack; stop: () => void } | null = null;
    const cameraSender = () => (local ?? gateway ?? guest)?.publishConnection?.getSenders().find((s) => s.track?.kind === 'video' || (outPicture && s.track === outPicture.track));
    const applyPicture = async () => {
      const sender = cameraSender();
      const want = !cameraStream || !sender ? null : loopCheck.checked ? 'loop' : timeCheck.checked ? 'time' : toneCheck.checked ? 'tone' : null;
      const loopTrack = programStream?.getVideoTracks()[0] ?? null;
      // The loopback follows the incoming stream: a reconnect brings a new track.
      if ((outPicture?.kind ?? null) === want && (want !== 'loop' || outPicture?.track === loopTrack)) return;
      const old = outPicture;
      if (want === 'time') timeClock ??= serverClock();
      outPicture =
        want === 'loop'
          ? loopTrack && { kind: 'loop', track: loopTrack, stop: () => {} }
          : want === 'time'
            ? { kind: 'time', ...makeTimePicture(timeClock!) }
            : want === 'tone'
              ? { kind: 'tone', ...makeTestPicture() }
              : null;
      await sender?.replaceTrack(outPicture?.track ?? cameraStream?.getVideoTracks()[0] ?? null);
      old?.stop();
    };
    toneCheck.addEventListener('change', async () => {
      // The tone and the loopback both replace the mic: one at a time.
      if (toneCheck.checked && loopCheck.checked) {
        loopCheck.checked = false;
        engine.setLoopback(false);
      }
      engine.setTestTone(toneCheck.checked);
      await applyPicture();
      if (toneCheck.checked) toast(`Test tone on: your microphone${cameraStream ? ' and camera are' : ' is'} replaced by a beep${cameraStream && !timeCheck.checked ? ' and a white flash' : ''} every 10 seconds (when TALK is on).`);
    });
    loopCheck.addEventListener('change', async () => {
      if (loopCheck.checked && toneCheck.checked) {
        toneCheck.checked = false;
        engine.setTestTone(false);
      }
      engine.setLoopback(loopCheck.checked);
      await applyPicture();
      if (loopCheck.checked) toast(`Loopback on: the incoming stream goes back instead of your microphone (when TALK is on)${cameraStream ? ' and your camera' : ''}.`);
    });
    timeCheck.addEventListener('change', async () => {
      await applyPicture();
      if (timeCheck.checked) toast(cameraStream ? 'Time on: the camera picture is replaced by a QR code and Finnish time (HH:MM:SS:ms) for the video-latency app.' : 'Time needs a camera picture: join with "Send camera" ticked.');
    });
    const diagnosticsBox = h(
      'details',
      {},
      h('summary', {}, 'Connection details'),
      h('label', { class: 'row' }, clockCheck, 'Show this computer’s clock over the picture (to measure the delay)'),
      h('label', { class: 'row' }, toneCheck, 'Send a test tone instead of the microphone (and a test picture instead of the camera): a beep and a white flash on every 10th second, for measuring the delay at the receiver'),
      h('label', { class: 'row' }, timeCheck, `Time: send a QR code and Finnish time (HH:MM:SS:ms) instead of the camera, to measure the picture's delay where it is shown: read it with ${window.location.host}/latency on a phone (or the video-latency app)`),
      h('label', { class: 'row' }, loopCheck, 'Loopback: send the incoming stream back instead of the microphone (and the camera), to compare at the production what goes out with what comes back (the round trip). The sound goes out only while TALK is on'),
      diagnostics,
    );
    const leaveBtn = h('button', { class: 'danger', type: 'button' }, 'Leave');

    // ---- Intercom lines ----
    const lines: IntercomLines = new IntercomLines({
      engine,
      controls,
      productionId: cfg.intercomProduction,
      homeLine,
      name: cfg.name,
      toast,
      onChange: (what) => {
        if (what === 'chip') return updateIcChip();
        if (what === 'order') {
          lineKeys.build();
          renderCompanionUrls();
          render(engine.getState());
        } else lineKeys.render(engine.getState());
        oi.report();
      },
    });
    const lineKeys = lineKeysView(lines, controls);
    const updateIcChip = () => {
      const c = lines.chip();
      setChip(icChip, c.ok, c.title);
    };

    const desk = h(
      'div',
      { class: 'desk' },
      h(
        'header',
        {},
        h('strong', {}, `${cfg.name}`),
        h('span', { class: 'muted' }, ` · position ${cfg.position}`),
        h('div', { class: 'chips' }, olChip, icChip, brChip),
        audio.button,
        leaveBtn,
      ),
      audio.dialog,
      picture.section,
      h(
        'aside',
        { class: 'panel' },
        stateBadge,
        h('div', { class: 'ctl-grid' }, talkBtn, icBtn, coughBtn),
        icTargets,
        h(
          'p',
          { class: 'muted keys' },
          'INTERCOM and COUGH act only while held; TALK dims meanwhile and comes back when you let go. Keys: F1 talk · hold F2/F3 intercom · 1–6 talk to line · Shift+1–6 listen to line · hold Space cough · P picture-in-picture · F fullscreen',
        ),
        meterView.el,
        h(
          'div',
          {},
          h('h3', {}, 'Intercom'),
          h('p', { class: 'muted keys' }, 'TALK: who INTERCOM talks to (orange, red while talking). LISTEN: what you hear (green).'),
          lineKeys.el,
        ),
        h(
          'details',
          {},
          h('summary', {}, 'Stream Deck (Companion)'),
          h(
            'p',
            { class: 'muted keys' },
            'With the "Eyevinn: Open Intercom" Companion module and companion/commentary-decks.companionconfig imported once (Companion pages 90–98). This page connects to the module by itself: PROGRAM is call 1, INTERCOM call 2, the lines you listen to calls 3–8 (six at a time), COUGH the global mute.',
          ),
          h('label', {}, 'Open Intercom module address', oiInput),
          oiStatus,
          deckLayoutPicker('single'),
          h(
            'details',
            {},
            h('summary', {}, 'Without the module: HTTP URLs'),
            h(
              'p',
              { class: 'muted keys' },
              'Generic: HTTP Requests module, GET. Hold buttons: …/down on press, …/up on release. Tally: poll state/onAir. The URLs work for this link only and expire with it.',
            ),
            companionUrls,
          ),
        ),
        diagnosticsBox,
      ),
      toastEl,
    );
    root.replaceChildren(desk);

    // ---- State rendering ----
    setChip(olChip, false, 'connecting');
    setChip(icChip, homeLine ? false : null, homeLine ? 'connecting' : 'no line in link');
    setChip(brChip, false, 'connecting');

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
      // Dimmed while INTERCOM or COUGH holds the mic off air; back on air when they're let go.
      talkBtn.classList.toggle('paused', isOnAirPaused(st));
      talkBtn.setAttribute('aria-pressed', String(st.programOn));
      icBtn.classList.toggle('active', controls.intercomOn);
      icBtn.setAttribute('aria-pressed', String(controls.intercomOn));
      coughBtn.classList.toggle('active', st.cough);
      icTargets.textContent = !homeLine
        ? ''
        : st.armedLines.length
          ? `INTERCOM talks to: ${st.armedLines.map((id) => lines.label(id)).join(', ')}`
          : 'INTERCOM talks to nobody: press TALK on a line below to join it.';
      lineKeys.render(st);
    };
    render(engine.getState());

    let lastMuted: boolean | null = null;
    engine.onChange((st) => {
      render(st);
      const muted = !isOnAir(st);
      if (muted !== lastMuted) {
        lastMuted = muted;
        void guest?.reportMute(muted);
      }
    });

    talkBtn.addEventListener('click', () => controls.run('talk/toggle'));
    tapHold(icBtn, controls, 'intercom');
    tapHold(coughBtn, controls, 'cough');
    bindKeyboard(controls, (i) => lines.order[i]);

    const bridgeUrl = new URL(window.location.href);
    bridgeUrl.protocol = bridgeUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    bridgeUrl.search = cfg.commentatorToken ? `?ct=${encodeURIComponent(cfg.commentatorToken)}` : '';
    bridgeUrl.hash = '';
    // The producer page shows a local SRT production as running once a commentator's program runs.
    let programState = 'starting';
    // The commentary as WebRTC on this computer's network (Local commentary, when the production asks for it).
    let lanWebrtc: string[] = [];
    const lanBox = h('div', { class: 'lan-webrtc', hidden: true });
    const renderLanWebrtc = () => {
      lanBox.hidden = !lanWebrtc.length;
      lanBox.replaceChildren(
        h('strong', {}, 'Commentary as WebRTC on this network'),
        h('p', { class: 'muted keys' }, 'For an OBS Browser Source or a browser on another computer in the same network. Add &clock=1 to show this computer’s clock.'),
        ...lanWebrtc.map((url) => {
          const copy = h('button', { type: 'button' }, 'Copy');
          copy.addEventListener('click', () => void navigator.clipboard.writeText(url).then(() => (copy.textContent = 'Copied')));
          return h('div', { class: 'row' }, h('code', {}, url), copy);
        }),
      );
    };
    diagnosticsBox.after(lanBox);
    // Set once leaving is possible (below); the producer may stop the production at any time.
    let onProducerStop = () => {};
    // The Stream Deck module's state, for the producer's connection health (set below).
    let deckState: OiStatus = 'connecting';
    const bridge = connectBridge(
      bridgeUrl.toString(),
      cfg.position,
      controls,
      engine,
      (ok) => setChip(brChip, ok, ok ? 'connected' : 'not connected'),
      // The LAN WebRTC addresses go to the producer page with the rest of the state.
      () => ({ program: programState, transport: local ? 'srt' : gateway ? 'webrtc' : 'openlive', webrtc: lanWebrtc.join(' ') }),
      () => onProducerStop(),
      {
        info: () => ({ name: cfg.name, ...devices(), duo: false }),
        onSet: (patch) => {
          setLevel(patch);
          toast(`The producer set your ${describePatch(patch)}.`);
        },
        onCommand: (command) => {
          if (command === 'mode/off') toast('The producer took you off air.');
          if (command === 'cough/down') toast('The producer is holding your cough: your microphone is cut.');
        },
        health: async () => {
          const ls = local?.lastStats;
          const media: LinkHealth[] = local
            ? [
                srtHealth('Incoming stream (SRT)', ls?.program),
                ...(ls?.pgm ? [srtHealth('PGM (SRT)', ls.pgm)] : []),
                srtHealth('Commentary out (SRT)', ls?.commentary),
              ]
            : gateway
              ? await Promise.all([
                  gatewayHealth('Incoming stream (WebRTC)', gateway.status('program'), gateway.connection('program')),
                  ...(gateway.hasPgm ? [gatewayHealth('PGM (WebRTC)', gateway.status('pgm'), gateway.connection('pgm'))] : []),
                  gatewayHealth('Commentary out (WebRTC)', gateway.status('commentary'), gateway.connection('commentary')),
                ])
              : await Promise.all([
                  webrtcHealth('Commentary to EOLPC', guest?.publishConnection),
                  ...(guest?.previewConnection
                    ? [webrtcHealth('Incoming stream from EOLPC', guest.previewConnection), webrtcHealth('PGM from EOLPC', guest.returnConnection)]
                    : [webrtcHealth('Program from EOLPC', guest?.returnConnection)]),
                ]);
          return { links: [...media, ...(await lines.health()), deckHealth('Stream Deck', deckState)], cpu: ls?.cpu ?? undefined };
        },
      },
    );
    const stopBridge = bridge.stop;

    // Stream Deck keys from Companion's Open Intercom module: the lines in key order, with who speaks.
    const startOi = () =>
      connectOpenIntercomModule({
        url: oiInput.value.trim() || OI_DEFAULT_URL,
        engine,
        controls,
        productionName: cfg.srt?.production ?? cfg.gw?.production ?? '',
        lines: () => lines.oiLines(),
        onStatus: (status, detail) => {
          deckState = status;
          oiStatus.textContent = {
            connecting: 'Open Intercom module: connecting… (is Companion running with the module?)',
            connected: 'Open Intercom module: connected. The Stream Deck controls this page.',
            busy: 'Open Intercom module: another browser is connected to it (e.g. the Open Intercom web app). Close it there; this page keeps trying.',
            off: `Open Intercom module: not connected${detail ? ` (${detail})` : ''}; trying again.`,
          }[status];
          oiStatus.className = status === 'connected' ? 'ok keys' : status === 'busy' ? 'error keys' : 'muted keys';
        },
      });
    let oi = startOi();
    oiInput.addEventListener('change', () => {
      store.set('oiUrl', oiInput.value.trim() || OI_DEFAULT_URL);
      oi.stop();
      oi = startOi();
    });

    // Companion URLs for this position only (the server signs a Companion token for it).
    let companionToken = '';
    function renderCompanionUrls() {
      if (!companionToken) return;
      const base = `${window.location.origin}/api/${encodeURIComponent(cfg.position)}`;
      const q = `?token=${encodeURIComponent(companionToken)}`;
      companionUrls.textContent = [
        ['TALK on/off', 'talk/toggle'],
        ['INTERCOM: press (to the lines with TALK selected, while held)', 'talkback/down'],
        ['INTERCOM: release', 'talkback/up'],
        ['COUGH: press', 'cough/down'],
        ['COUGH: release', 'cough/up'],
        ['Tally (on air: true/false)', 'state/onAir'],
        ['Tally (INTERCOM down: true/false)', 'state/intercom'],
        ...lines.order.flatMap((id) => [
          [`${lines.label(id)}: TALK (join / leave)`, `line/${id}/talk`],
          [`${lines.label(id)}: LISTEN on/off`, `line/${id}/listen`],
        ]),
      ]
        .map(([label, cmd]) => `${label}\n${base}/${cmd}${q}`)
        .join('\n\n');
    }
    if (cfg.commentatorToken) {
      fetch('/commentator-api/companion', { headers: { 'x-commentator-token': cfg.commentatorToken } })
        .then(async (res) => {
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
          companionToken = ((await res.json()) as { token: string }).token;
          renderCompanionUrls();
        })
        .catch((err) => (companionUrls.textContent = `Not available: ${(err as Error).message}`));
    } else {
      companionUrls.textContent = 'Not available: this link has no commentator token.';
    }

    // ---- Publish commentary (+ optional camera), play the program ----
    const publishTracks = [...engine.programSend.stream.getAudioTracks()];
    let cameraStream: MediaStream | undefined;
    if (cfg.camera) {
      cameraStream = await navigator.mediaDevices
        .getUserMedia({ video: { deviceId: cfg.cameraId ? { exact: cfg.cameraId } : undefined, width: 1280, height: 720, frameRate: 30 } })
        .catch(() => {
          toast('Camera unavailable — sending audio only.');
          return undefined;
        });
      cameraStream?.getVideoTracks().forEach((t) => publishTracks.push(t));
    }

    // The stream heard (and looped back): the incoming stream, or with EOLPC the big picture's.
    function onProgram(stream: MediaStream | null) {
      if (!local && !gateway && (stream ? 'running' : 'starting') !== programState) {
        programState = stream ? 'running' : 'starting';
        bridge.report();
      }
      programStream = stream;
      if (loopCheck.checked) void applyPicture();
      programMsg.hidden = !!stream && stream.getVideoTracks().length > 0;
      engine.setProgramReturn(stream);
    }
    const onReturn = (stream: MediaStream | null) => {
      video.srcObject = stream;
      // With a PGM feed (Local SRT or WebRTC gateway), the picture-in-picture shows that instead.
      if (!local?.hasPgm && !gateway?.hasPgm) pipVideo.srcObject = stream;
      onProgram(stream);
    };
    const onPgm = (stream: MediaStream | null) => (pipVideo.srcObject = stream);
    if (local) {
      await local.connect(new MediaStream(publishTracks), onReturn, onPgm);
      setChip(olChip, null, 'connecting');
    } else if (gateway) {
      // A republished commentary has a new camera sender: keep the test picture on it.
      gateway.onRepublish = (pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (outPicture && sender) void sender.replaceTrack(outPicture.track);
      };
      await gateway.connect(new MediaStream(publishTracks), onReturn, onPgm);
      setChip(olChip, null, 'connecting');
    } else if (guest) {
      // The return is the PGM; the source's undelayed preview, when the production has one, is the other picture.
      const join = await guest.connect(new MediaStream(publishTracks), (stream) => picture.setFeeds({ pgm: stream }), {
        input: cfg.sourceInput,
        onStream: (stream) => picture.setFeeds({ incoming: stream }),
      });
      returnSelect.value = join.returnMode ?? join.defaultMode ?? 'program-minus';
      if (guest.previewPlaying) {
        toast(`Incoming stream: ${guest.previewPlaying.label}, undelayed, with its sound. The PGM is the picture-in-picture (PiP or P to show it).`);
      }
      // Show the operator the real (off-air) state from the moment the session exists.
      lastMuted = !isOnAir(engine.getState());
      void guest.reportMute(lastMuted);
      setChip(olChip, true, join.whipUrl ? 'publishing' : 'return only');
      if (!join.whipUrl) toast('This slot is return-only: EOLPC is not taking your audio from this page.');
      if (!join.feeds?.length) programMsg.textContent = 'No return feed yet — the production may not be live.';
    }

    // (The gateway reconnects by itself; its state is shown by the timer below.)
    const media = local ?? guest;
    media?.publishConnection?.addEventListener('connectionstatechange', () => {
      const st = media.publishConnection?.connectionState;
      if (!local) setChip(olChip, st === 'connected' ? true : st === 'failed' ? false : null, st);
      if (st === 'failed') toast(local ? 'Lost the connection to Local commentary. Is it still running? Leave and rejoin.' : 'Lost connection to EOLPC. Leave and rejoin.');
    });

    // WebRTC gateway: each leg's state on the chip; the producer page shows the production running with the incoming stream.
    const describeLeg = (what: string, name: LegName) => {
      const s = gateway!.status(name);
      return `${what}: ${s.state}${s.error && s.state !== 'running' ? ` (${s.error})` : ''}${s.reconnects ? `, reconnects ${s.reconnects}` : ''}`;
    };
    const gatewayTimer = gateway
      ? window.setInterval(() => {
          const legs: LegName[] = gateway.hasPgm ? ['program', 'pgm', 'commentary'] : ['program', 'commentary'];
          const states = legs.map((l) => gateway.status(l).state);
          const program = gateway.status('program');
          if (program.state !== programState) {
            programState = program.state;
            bridge.report();
          }
          setChip(
            olChip,
            states.every((s) => s === 'running') ? true : states.includes('reconnecting') ? false : null,
            legs.map((l) => `${l === 'program' ? 'incoming' : l === 'pgm' ? 'PGM' : 'commentary'} ${gateway.status(l).state}`).join(', '),
          );
          if (program.state !== 'running' && !video.srcObject) {
            programMsg.hidden = false;
            programMsg.textContent = program.error ? `Incoming stream: ${program.error}. Trying again…` : 'Waiting for the incoming stream (WebRTC)…';
          }
        }, 1000)
      : undefined;

    // Local SRT: both SRT connections are shown on the chip and in Connection details.
    let warnedSlow = false;
    const localTimer = local
      ? window.setInterval(() => {
          const s = local.lastStats;
          if (!s) return;
          const urls = s.lanWebrtc ?? [];
          if (urls.join(' ') !== lanWebrtc.join(' ')) {
            lanWebrtc = urls;
            renderLanWebrtc();
            bridge.report();
          }
          if (s.program.state !== programState) {
            programState = s.program.state;
            bridge.report();
          }
          const both = s.program.state === 'running' && s.commentary.state === 'running';
          const bad = ['reconnecting', 'stalled'].includes(s.program.state) || ['reconnecting', 'stalled'].includes(s.commentary.state);
          setChip(
            olChip,
            both ? true : bad ? false : null,
            `incoming ${s.program.state}${s.pgm ? `, PGM ${s.pgm.state}` : ''}, commentary ${s.commentary.state}`,
          );
          if (s.program.state !== 'running' && !video.srcObject) {
            programMsg.hidden = false;
            programMsg.textContent = s.program.state === 'reconnecting'
              ? `Incoming stream SRT: trying again… ${s.program.error ?? ''}`
              : 'Waiting for the incoming stream from the production (SRT)…';
          }
          if (s.program.slow && !warnedSlow) {
            warnedSlow = true;
            toast('This computer is not keeping up with the picture. Close other programs, or ask the producer for 720p.');
          }
        }, 1000)
      : undefined;

    // ---- Open Intercom: all lines shown, a session only on lines in use ----
    if (homeLine && cfg.intercomProduction) {
      try {
        await lines.start();
      } catch (err) {
        setChip(icChip, false, String(err));
        toast(`Intercom: ${(err as Error).message}`);
      }
    }

    // ---- Connection details (only measured while open) ----
    const diagTimer = window.setInterval(async () => {
      if (!diagnosticsBox.open) return;
      const rows = await lines.diagnostics(engine.getState());
      const ls = local?.lastStats;
      diagnostics.textContent = [
        ...(rows.length ? rows : [homeLine ? 'Intercom: joining…' : 'Intercom: no line in this link']),
        ...(local
          ? [
              `Local commentary (${ls?.encoder ?? '?'}, preview ${ls?.preview ?? '?'}, CPU ${ls?.cpu ?? '?'} %)`,
              ls ? describeProcess(`Incoming stream SRT in ${ls.input}`, ls.program) : 'Incoming stream: …',
              ...(ls?.pgm ? [describeProcess(`PGM SRT in ${ls.pgmInput ?? ''} (picture-in-picture)`, ls.pgm)] : []),
              ls ? describeProcess(`Commentary SRT out ${ls.output}`, ls.commentary) : 'Commentary: …',
              `Page → Local commentary: ${local.publishConnection?.connectionState ?? 'not connected'}`,
            ]
          : gateway && cfg.gw
            ? [
                describeLeg(`Incoming stream WHEP from ${hostOf(cfg.gw.input.url)}`, 'program'),
                ...(gateway.hasPgm && cfg.gw.pgm ? [describeLeg(`PGM WHEP from ${hostOf(cfg.gw.pgm.url)} (picture-in-picture)`, 'pgm')] : []),
                describeLeg(`Commentary WHIP to ${hostOf(cfg.gw.output.url)}`, 'commentary'),
              ]
          : [`EOLPC send: ${guest?.publishConnection?.connectionState ?? 'not connected'}`]),
        'Packets in should grow while someone talks on a line. If they stay at 0, nothing arrives: the speaker may be muted.',
      ].join('\n');
    }, 2000);

    // ---- Leave ----
    let left = false;
    const leave = async () => {
      if (left) return;
      left = true;
      stopBridge();
      oi.stop();
      window.clearInterval(diagTimer);
      window.clearInterval(localTimer);
      window.clearInterval(gatewayTimer);
      picture.stop();
      meterView.stop();
      await Promise.all([guest?.leave(), local?.leave(), gateway?.leave(), lines.stop()]);
      cameraStream?.getTracks().forEach((t) => t.stop());
      outPicture?.stop();
      timeClock?.stop();
    };
    leaveBtn.addEventListener('click', async () => {
      leaveBtn.disabled = true;
      await leave();
      // Back to the start page (sign-in, producer key, or another commentator link).
      window.location.assign('/producer');
    });
    onProducerStop = async () => {
      if (left) return;
      leaveBtn.disabled = true;
      await leave();
      root.replaceChildren(stoppedCard(!!local));
    };
    window.addEventListener('pagehide', () => void leave());
  }
}
