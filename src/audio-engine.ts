// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Web Audio routing for a commentary position.
 *
 *   mic ──► micGain ──► coughGain ──┬─► programSendGain ─► lowCut ─► limiter ─► limiterTrim ─► programSend   (on air: EOLPC, WHIP)
 *                       ├─► lineSendGain[L] ──► lineSend[L]          (to intercom line L)
 *                       ├─► micOut                                   (to the other commentator at a desk for two)
 *                       └─► sidetoneGain ─────┐
 *   program return ──► programReturnGain ─────┼─► monitorBus ──► headphones
 *   line L return ───► lineListenGain[L] ─► intercomReturnGain ┘
 *   the other commentator's micOut ──► otherGain ┘
 *
 * State:
 *   programOn    latched TALK (on air) or off air
 *   armedLines   intercom lines selected to talk to (TALK on the line, orange)
 *   listenLines  intercom lines heard in the headphones (LISTEN on the line, green)
 *   talkLines    intercom lines being talked on right now (INTERCOM pressed: the
 *                armed lines; or a line keyed directly from Companion)
 *   cough        mic cut on every path, sidetone included
 *   micLevel     the mic's level before everything else (a sound card without faders)
 *   airLowCut    80 Hz high-pass on the air feed (handling noise, rumble, wind); not set = on
 *   airLimiter   peak limiter on the air feed, ceiling about −2 dBFS; not set = on
 *
 * The air feed's filter and limiter are switched by their settings, not by
 * rerouting, so the feed's delay (the limiter's 6 ms look-ahead) never jumps.
 *
 * Derived:
 *   on air      programOn && no talkLines && !cough
 *   program     ducked while talking on any intercom line
 *   listening   the listened lines, plus any line while talking on it, so the
 *               reply is heard
 */

export type Mode = 'talk' | 'intercom' | 'off';

export interface AudioState {
  programOn: boolean;
  armedLines: string[];
  listenLines: string[];
  talkLines: string[];
  cough: boolean;
  programReturnLevel: number;
  intercomReturnLevel: number;
  /** Microphone level (1 = as the device sends it, up to 2); not set = 1. */
  micLevel?: number;
  /** Program / intercom return off in the headphones, keeping their levels. */
  programMuted?: boolean;
  intercomMuted?: boolean;
  /** Level of each intercom line in the headphones (1 when not set). */
  lineLevels?: Record<string, number>;
  sidetoneLevel: number;
  /** The other commentator at a desk for two, in the headphones (0 / not set = not heard). */
  otherLevel?: number;
  duckDb: number;
  /** Peak limiter on the air feed (not set = on). */
  airLimiter?: boolean;
  /** 80 Hz low cut on the air feed (not set = on). */
  airLowCut?: boolean;
}

export function modeOf(s: Pick<AudioState, 'programOn' | 'talkLines'>): Mode {
  if (s.talkLines.length) return 'intercom';
  return s.programOn ? 'talk' : 'off';
}

export function isOnAir(s: AudioState): boolean {
  return modeOf(s) === 'talk' && !s.cough;
}

/** ON AIR is latched, but INTERCOM or COUGH holds the mic off air for now (TALK shown dimmed). */
export function isOnAirPaused(s: AudioState): boolean {
  return s.programOn && !isOnAir(s);
}

const RAMP_SECONDS = 0.01;

/**
 * The air limiter: a DynamicsCompressorNode set hard (ratio 20, no knee, 1 ms attack).
 * Web Audio adds make-up gain of (1 / gain at 0 dBFS)^0.6 to it, which would make
 * the commentary louder; LIMITER_TRIM_DB takes it off again, so sound under the
 * threshold passes at unity. Measured in Edge: −20 dBFS in → −20.00 out; 0 dBFS
 * → −2.7; +12 dBFS (mic level 2 and a shout) → −2.0; a +6 dB step is held from
 * its first sample (6 ms look-ahead).
 */
export const LIMITER = { thresholdDb: -3, ratio: 20, attack: 0.001, release: 0.1 };
export const LIMITER_TRIM_DB = 0.6 * (LIMITER.thresholdDb + (0 - LIMITER.thresholdDb) / LIMITER.ratio);
/** Low cut on air: 12 dB/octave from here down; "off" moves it to 5 Hz (below hearing) instead of rerouting. */
export const LOW_CUT_HZ = 80;
const LOW_CUT_OFF_HZ = 5;

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

interface LineNodes {
  send: GainNode;
  dest: MediaStreamAudioDestinationNode;
  listen: GainNode;
  sources: Map<string, MediaStreamAudioSourceNode>;
}

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly programSend: MediaStreamAudioDestinationNode;
  readonly micAnalyser: AnalyserNode;
  readonly programAnalyser: AnalyserNode;
  readonly intercomAnalyser: AnalyserNode;
  /** This commentator's microphone after its level and COUGH, for the other one at a desk for two. */
  readonly micOut: MediaStreamAudioDestinationNode;

  private micSource?: MediaStreamAudioSourceNode;
  private micStream?: MediaStream;
  private readonly micGain: GainNode;
  private readonly coughGain: GainNode;
  private readonly programSendGain: GainNode;
  private readonly lowCut: BiquadFilterNode;
  private readonly limiter: DynamicsCompressorNode;
  private readonly limiterTrim: GainNode;
  private readonly sidetoneGain: GainNode;
  private readonly programReturnGain: GainNode;
  private readonly intercomReturnGain: GainNode;
  private readonly monitorBus: GainNode;
  private readonly otherGain: GainNode;
  private otherSource?: MediaStreamAudioSourceNode;
  private programReturnSource?: MediaStreamAudioSourceNode;
  private readonly lines = new Map<string, LineNodes>();
  // Chrome only pulls remote WebRTC audio into Web Audio if the stream is also
  // attached to a media element, so keep muted sinks alive for each return.
  private readonly returnSinks = new Map<string, HTMLAudioElement>();

  // Start off air: joining must never put a commentator live by accident.
  private state: AudioState = {
    programOn: false,
    armedLines: [],
    listenLines: [],
    talkLines: [],
    cough: false,
    programReturnLevel: 1,
    intercomReturnLevel: 1,
    sidetoneLevel: 0,
    duckDb: -15,
  };
  private listeners = new Set<(s: AudioState) => void>();

  constructor() {
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });

    this.micGain = this.ctx.createGain();
    this.coughGain = this.ctx.createGain();
    this.programSendGain = this.ctx.createGain();
    this.sidetoneGain = this.ctx.createGain();
    this.programReturnGain = this.ctx.createGain();
    this.intercomReturnGain = this.ctx.createGain();
    this.monitorBus = this.ctx.createGain();
    this.otherGain = this.ctx.createGain();
    this.lowCut = this.ctx.createBiquadFilter();
    this.lowCut.type = 'highpass';
    this.lowCut.Q.value = Math.SQRT1_2;
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.knee.value = 0;
    this.limiter.attack.value = LIMITER.attack;
    this.limiter.release.value = LIMITER.release;
    this.limiterTrim = this.ctx.createGain();

    this.programSend = this.ctx.createMediaStreamDestination();
    this.programSend.channelCount = 1;
    this.micOut = this.ctx.createMediaStreamDestination();
    this.micOut.channelCount = 1;

    this.micAnalyser = this.makeAnalyser();
    this.programAnalyser = this.makeAnalyser();
    this.intercomAnalyser = this.makeAnalyser();

    this.micGain.connect(this.coughGain);
    this.coughGain.connect(this.micAnalyser);
    this.coughGain.connect(this.programSendGain).connect(this.lowCut).connect(this.limiter).connect(this.limiterTrim).connect(this.programSend);
    this.coughGain.connect(this.sidetoneGain).connect(this.monitorBus);
    this.coughGain.connect(this.micOut);
    this.otherGain.connect(this.monitorBus);
    this.programReturnGain.connect(this.programAnalyser);
    this.programReturnGain.connect(this.monitorBus);
    this.intercomReturnGain.connect(this.intercomAnalyser);
    this.intercomReturnGain.connect(this.monitorBus);
    this.monitorBus.connect(this.ctx.destination);

    this.apply(true);
  }

  private makeAnalyser(): AnalyserNode {
    const a = this.ctx.createAnalyser();
    a.fftSize = 1024;
    a.smoothingTimeConstant = 0.3;
    return a;
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  /**
   * Broadcast-quality capture: all browser voice processing off. Commentators
   * must wear headphones because echo cancellation is disabled.
   */
  async openMicrophone(deviceId?: string): Promise<MediaStream> {
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micSource?.disconnect();

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
        sampleRate: 48000,
        channelCount: 1,
      },
      video: false,
    });
    this.micSource = this.ctx.createMediaStreamSource(this.micStream);
    this.syncMic();
    return this.micStream;
  }

  /** The microphone feeds the chain unless the test tone or the loopback replaces it. */
  private syncMic(): void {
    if (this.testTone || this.loopback) this.micSource?.disconnect();
    else this.micSource?.connect(this.micGain);
  }

  private loopback = false;

  /**
   * Replaces the microphone with the incoming program as received here, so the
   * production can compare what it sends with what comes back (the whole round
   * trip). Goes where the mic goes, so only on air while TALK is on.
   */
  setLoopback(on: boolean): void {
    if (on === this.loopback) return;
    this.loopback = on;
    if (on) this.programReturnSource?.connect(this.coughGain);
    else this.programReturnSource?.disconnect(this.coughGain);
    this.syncMic();
  }

  private testTone?: { osc: OscillatorNode; gain: GainNode; timer: number };

  /**
   * Replaces the microphone with a 1 kHz beep on every 10th second of this
   * computer's clock, so the receiving end can measure the commentary's delay
   * (local-commentary/test-source.mjs --measure). Goes everywhere the mic goes.
   */
  setTestTone(on: boolean): void {
    if (on === !!this.testTone) return;
    if (!on) {
      const t = this.testTone!;
      window.clearInterval(t.timer);
      t.osc.stop();
      t.gain.disconnect();
      this.testTone = undefined;
      this.syncMic();
      return;
    }
    this.micSource?.disconnect();
    const osc = this.ctx.createOscillator();
    osc.frequency.value = 1000;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    osc.connect(gain).connect(this.coughGain);
    osc.start();
    // Each 10-s mark is scheduled once, from the audio clock and the wall clock read together.
    let scheduled = 0;
    const timer = window.setInterval(() => {
      const nowMs = Date.now();
      const next = Math.ceil(nowMs / 10_000) * 10_000;
      if (next === scheduled || next - nowMs < 300) return;
      scheduled = next;
      const at = this.ctx.currentTime + (next - nowMs) / 1000;
      gain.gain.setValueAtTime(0.8, at);
      gain.gain.setValueAtTime(0, at + 0.15);
    }, 200);
    this.testTone = { osc, gain, timer };
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    const ctx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (ctx.setSinkId) await ctx.setSinkId(deviceId);
  }

  /** The other commentator's microphone (their micOut) at a desk for two; heard at otherLevel. */
  setOtherMic(stream: MediaStream | null): void {
    this.otherSource?.disconnect();
    this.otherSource = stream ? this.ctx.createMediaStreamSource(stream) : undefined;
    this.otherSource?.connect(this.otherGain);
  }

  setProgramReturn(stream: MediaStream | null): void {
    this.programReturnSource?.disconnect();
    this.programReturnSource = this.attachReturn('program', stream, this.programReturnGain);
    // A new incoming stream (a reconnect) is looped back as the old one was.
    if (this.loopback) this.programReturnSource?.connect(this.coughGain);
  }

  // ---- Intercom lines ------------------------------------------------------

  /** Creates the send/listen path for a line; returns the track to send on it. */
  addLine(lineId: string): MediaStreamTrack {
    let nodes = this.lines.get(lineId);
    if (!nodes) {
      const send = this.ctx.createGain();
      const dest = this.ctx.createMediaStreamDestination();
      dest.channelCount = 1;
      const listen = this.ctx.createGain();
      this.coughGain.connect(send).connect(dest);
      listen.connect(this.intercomReturnGain);
      nodes = { send, dest, listen, sources: new Map() };
      this.lines.set(lineId, nodes);
      this.apply(true);
    }
    return nodes.dest.stream.getAudioTracks()[0];
  }

  /**
   * SMB forwards each active speaker on a line as its own track (no server
   * mix), so each line's return is summed here, one source per track.
   */
  addLineTrack(lineId: string, track: MediaStreamTrack): void {
    const nodes = this.lines.get(lineId);
    const key = `line:${lineId}:${track.id}`;
    if (!nodes || nodes.sources.has(key)) return;
    const source = this.attachReturn(key, new MediaStream([track]), nodes.listen);
    if (!source) return;
    nodes.sources.set(key, source);
    track.addEventListener('ended', () => {
      source.disconnect();
      nodes.sources.delete(key);
      this.dropSink(key);
    });
  }

  removeLine(lineId: string): void {
    const nodes = this.lines.get(lineId);
    if (!nodes) return;
    nodes.sources.forEach((s, key) => {
      s.disconnect();
      this.dropSink(key);
    });
    nodes.send.disconnect();
    nodes.listen.disconnect();
    this.lines.delete(lineId);
  }

  clearLines(): void {
    [...this.lines.keys()].forEach((id) => this.removeLine(id));
  }

  // ---- Returns -------------------------------------------------------------

  private attachReturn(
    key: string,
    stream: MediaStream | null,
    target: AudioNode,
  ): MediaStreamAudioSourceNode | undefined {
    this.dropSink(key);
    if (!stream || stream.getAudioTracks().length === 0) return undefined;

    const sink = new Audio();
    sink.muted = true;
    sink.srcObject = stream;
    void sink.play().catch(() => undefined);
    this.returnSinks.set(key, sink);

    const source = this.ctx.createMediaStreamSource(stream);
    source.connect(target);
    return source;
  }

  private dropSink(key: string): void {
    this.returnSinks.get(key)?.remove();
    this.returnSinks.delete(key);
  }

  // ---- State ---------------------------------------------------------------

  /** How much the air limiter is turning the commentary down right now, in dB (0 = not at all). */
  get limiting(): number {
    return (this.state.airLimiter ?? true) ? Math.min(0, this.limiter.reduction) : 0;
  }

  getState(): AudioState {
    const s = this.state;
    return { ...s, armedLines: [...s.armedLines], listenLines: [...s.listenLines], talkLines: [...s.talkLines] };
  }

  update(patch: Partial<AudioState>): void {
    this.state = { ...this.state, ...patch };
    this.apply(false);
    this.listeners.forEach((fn) => fn(this.getState()));
  }

  onChange(fn: (s: AudioState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private apply(immediate: boolean): void {
    const s = this.state;
    const mode = modeOf(s);
    const duck = mode === 'intercom' ? dbToGain(s.duckDb) : 1;
    this.set(this.micGain, s.micLevel ?? 1, immediate);
    this.set(this.coughGain, s.cough ? 0 : 1, immediate);
    this.set(this.programSendGain, mode === 'talk' ? 1 : 0, immediate);
    // Ratio 1 is no limiting and no make-up gain, so the trim goes back to unity with it.
    const limit = s.airLimiter ?? true;
    const t = this.ctx.currentTime;
    this.limiter.threshold.setValueAtTime(limit ? LIMITER.thresholdDb : 0, t);
    this.limiter.ratio.setValueAtTime(limit ? LIMITER.ratio : 1, t);
    this.set(this.limiterTrim, limit ? dbToGain(LIMITER_TRIM_DB) : 1, immediate);
    this.lowCut.frequency.setValueAtTime((s.airLowCut ?? true) ? LOW_CUT_HZ : LOW_CUT_OFF_HZ, t);
    this.set(this.sidetoneGain, s.sidetoneLevel, immediate);
    this.set(this.otherGain, s.otherLevel ?? 0, immediate);
    this.set(this.programReturnGain, s.programMuted ? 0 : s.programReturnLevel * duck, immediate);
    this.set(this.intercomReturnGain, s.intercomMuted ? 0 : s.intercomReturnLevel, immediate);
    for (const [id, nodes] of this.lines) {
      const talking = s.talkLines.includes(id);
      this.set(nodes.send, talking ? 1 : 0, immediate);
      this.set(nodes.listen, talking || s.listenLines.includes(id) ? (s.lineLevels?.[id] ?? 1) : 0, immediate);
    }
  }

  private set(node: GainNode, value: number, immediate: boolean): void {
    const t = this.ctx.currentTime;
    node.gain.cancelScheduledValues(t);
    if (immediate) node.gain.setValueAtTime(value, t);
    else node.gain.setTargetAtTime(value, t, RAMP_SECONDS / 3);
  }
}

/** Peak level of an analyser in dBFS, for meters. */
export function peakDb(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buf);
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = Math.abs(buf[i]);
    if (v > peak) peak = v;
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}
