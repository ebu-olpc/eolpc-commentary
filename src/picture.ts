// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { h, store } from './util';

/** HH:MM:SS.mmm of this computer's clock. */
export const clockText = (d = new Date()) =>
  `${[d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')}.${String(d.getMilliseconds()).padStart(3, '0')}`;

/**
 * The picture on the desk: the incoming stream big, the PGM as picture-in-picture
 * (button PiP or P; click it to move it to another corner), fullscreen (button or
 * F; Esc leaves), and optionally this computer's clock over it, to compare with a
 * clock in the program and see the delay. Sound is not played here: the audio
 * engine plays it.
 */
/** What is big (and heard): the incoming stream, or the PGM while there is no incoming stream. */
export type BigView = 'incoming' | 'pgm';

export function pictureView(o: {
  waiting: string;
  toast: (msg: string) => void;
  /** With setFeeds: the stream to hear (the big picture's) changed. */
  onHeard?: (stream: MediaStream | null, view: BigView) => void;
}): {
  section: HTMLElement;
  video: HTMLVideoElement;
  pipVideo: HTMLVideoElement;
  programMsg: HTMLElement;
  /** The "show this computer's clock" checkbox, for Connection details. */
  clockCheck: HTMLInputElement;
  /**
   * EOLPC, as with SRT: the incoming stream (the picked input's undelayed
   * commentator preview) big and heard, the PGM (the return) as the
   * picture-in-picture. Without an incoming stream, the PGM is both, and heard.
   */
  setFeeds: (f: { incoming?: MediaStream | null; pgm?: MediaStream | null }) => void;
  view: () => BigView;
  stop: () => void;
} {
  const video = h('video', { autoplay: true, playsinline: true, muted: true });
  video.muted = true; // audio is played through the engine, not the element
  const programMsg = h('div', { class: 'overlay-msg' }, o.waiting);
  const clock = h('div', { class: 'clock', hidden: true });
  const clockCheck = h('input', { type: 'checkbox' });
  let clockFrame = 0;
  clockCheck.addEventListener('change', () => {
    clock.hidden = !clockCheck.checked;
    cancelAnimationFrame(clockFrame);
    const tick = () => {
      clock.textContent = clockText();
      clockFrame = requestAnimationFrame(tick);
    };
    if (clockCheck.checked) tick();
  });

  const pipVideo = h('video', { autoplay: true, playsinline: true, muted: true, hidden: true });
  pipVideo.muted = true;
  pipVideo.title = 'PGM. Click to move it to another corner.';
  const pipBtn = h('button', { type: 'button', class: 'view-btn', title: 'Picture-in-picture: PGM small on top (P)' }, 'PiP');
  const fsBtn = h('button', { type: 'button', class: 'view-btn', title: 'Fullscreen (F); Esc to leave' }, 'Fullscreen');
  const section = h('section', { class: 'program' }, video, pipVideo, programMsg, clock, h('div', { class: 'view-bar' }, pipBtn, fsBtn));

  // ---- Incoming stream and PGM (setFeeds) ----
  const feeds: { incoming: MediaStream | null; pgm: MediaStream | null } = { incoming: null, pgm: null };
  let heard: MediaStream | null | undefined;
  const viewNow = (): BigView => (feeds.incoming ? 'incoming' : 'pgm');
  const renderFeeds = () => {
    const view = viewNow();
    const big = view === 'incoming' ? feeds.incoming : feeds.pgm;
    const small = feeds.pgm ?? big;
    if (video.srcObject !== big) video.srcObject = big;
    if (pipVideo.srcObject !== small) pipVideo.srcObject = small;
    programMsg.hidden = !!big && big.getVideoTracks().length > 0;
    if (big !== heard) {
      heard = big;
      o.onHeard?.(big, view);
    }
  };
  const CORNERS = ['br', 'bl', 'tl', 'tr'];
  let pipCorner = store.get('pipCorner', 'br');
  const placePip = () => (pipVideo.className = `pip ${pipCorner}`);
  const setPip = (on: boolean) => {
    pipVideo.hidden = !on;
    pipBtn.classList.toggle('active', on);
    pipBtn.setAttribute('aria-pressed', String(on));
    store.set('pip', on);
  };
  placePip();
  setPip(store.get('pip', false));
  pipBtn.addEventListener('click', () => setPip(pipVideo.hidden));
  pipVideo.addEventListener('click', () => {
    pipCorner = CORNERS[(CORNERS.indexOf(pipCorner) + 1) % CORNERS.length];
    store.set('pipCorner', pipCorner);
    placePip();
  });
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else section.requestFullscreen().catch((err) => o.toast(`Fullscreen not available: ${(err as Error).message}`));
  };
  fsBtn.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    const on = document.fullscreenElement === section;
    fsBtn.textContent = on ? 'Exit fullscreen' : 'Fullscreen';
    fsBtn.classList.toggle('active', on);
  });
  // P and F, unless typing (the commentary keys are in bindKeyboard).
  const onKey = (e: KeyboardEvent) => {
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'KeyP') setPip(pipVideo.hidden);
    else if (e.code === 'KeyF') toggleFullscreen();
  };
  window.addEventListener('keydown', onKey);

  return {
    section,
    video,
    pipVideo,
    programMsg,
    clockCheck,
    setFeeds: (f) => {
      if (f.incoming !== undefined) feeds.incoming = f.incoming;
      if (f.pgm !== undefined) feeds.pgm = f.pgm;
      // WHEP calls back once per track on the same stream: the sound is attached again when its track arrives.
      const touched = [f.incoming, f.pgm].filter((s) => s !== undefined);
      if (touched.includes(heard ?? null)) heard = undefined;
      renderFeeds();
    },
    view: viewNow,
    stop: () => {
      cancelAnimationFrame(clockFrame);
      window.removeEventListener('keydown', onKey);
    },
  };
}
