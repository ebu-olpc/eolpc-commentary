// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The commentary as WebRTC on the commentator's local network, for an OBS
 * Browser Source or a browser on another computer in the same network.
 * Nearly instant, because nothing is re-encoded: it is the browser's own
 * stream (VP8 + Opus) as MediaMTX received it.
 *
 * MediaMTX listens on 127.0.0.1 only, so this relays both the WHEP signalling
 * and the media (ICE over TCP) from the LAN to it. The candidate in each answer
 * gets the address the viewer used to reach this page, so it works on whichever
 * network the computer is on. A random key in the URL keeps it to people given
 * the link. Windows may ask once whether Node.js may accept connections from the
 * network; without that, the page cannot be reached from other computers.
 *
 *   http://<lan address>:<port>/?k=<key>            the player
 *   http://<lan address>:<port>/?k=<key>&clock=1    with this computer's clock (to measure the delay)
 */
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';

/** This computer's LAN IPv4 addresses, private ranges first (100.64/10, e.g. Tailscale, last). */
export function lanAddresses() {
  const all = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  const rank = (ip) => (/^(192\.168|10)\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 0 : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ? 2 : 1);
  return [...new Set(all)].sort((a, b) => rank(a) - rank(b));
}

const page = (path) => `<!doctype html><meta charset="utf-8"><title>Commentary (WebRTC)</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;background:#000;height:100%;overflow:hidden}
video{width:100%;height:100%;object-fit:contain}
#clock{position:fixed;left:0;right:0;bottom:0;text-align:center;font:700 6vw/1.2 ui-monospace,Consolas,monospace;color:#0f0;background:rgba(0,0,0,.7)}
#info{position:fixed;top:0;left:0;font:13px system-ui;color:#aaa;background:rgba(0,0,0,.6);padding:4px 8px}
#info:empty{display:none}
button{position:fixed;top:40%;left:50%;transform:translateX(-50%);font:600 18px system-ui;padding:12px 20px}</style>
<video id="v" autoplay playsinline></video><div id="info">connecting…</div>
<script>
const q = new URLSearchParams(location.search);
const k = q.get('k') || '';
let offset = 0;
const pad = (n, w = 2) => String(n).padStart(w, '0');
if (q.get('clock')) {
  const clock = document.createElement('div');
  clock.id = 'clock';
  document.body.append(clock);
  (function tick() { const d = new Date(Date.now() + offset); clock.textContent = 'now ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3); requestAnimationFrame(tick); })();
}
async function sync() {
  let best = null;
  for (let i = 0; i < 8; i++) {
    const t0 = Date.now(); const { now } = await (await fetch('/time', { cache: 'no-store' })).json(); const t1 = Date.now();
    if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, offset: now - (t0 + t1) / 2 };
  }
  offset = best.offset;
}
async function play() {
  const pc = new RTCPeerConnection();
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });
  const ms = new MediaStream();
  pc.ontrack = (e) => {
    if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0;
    ms.addTrack(e.track);
    v.srcObject = ms;
    // A normal browser only plays sound after a click; OBS plays it at once.
    v.play().catch(() => {
      v.muted = true;
      v.play();
      if (!document.querySelector('button')) {
        const b = document.createElement('button');
        b.textContent = 'Click for sound';
        b.onclick = () => { v.muted = false; b.remove(); };
        document.body.append(b);
      }
    });
  };
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((r) => setTimeout(r, 300));
  const res = await fetch('/whep?k=' + encodeURIComponent(k), { method: 'POST', headers: { 'content-type': 'application/sdp' }, body: pc.localDescription.sdp });
  if (!res.ok) { info.textContent = res.status === 403 ? 'Wrong or old link.' : 'Waiting for the commentary… (' + res.status + ')'; return setTimeout(play, 3000); }
  await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
  pc.onconnectionstatechange = () => {
    info.textContent = pc.connectionState === 'connected' ? '' : pc.connectionState;
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) { pc.close(); setTimeout(play, 2000); }
  };
}
sync().catch(() => {});
setInterval(() => sync().catch(() => {}), 60000);
play();
</script>`;

/**
 * @param {object} o
 * @param {number} o.webrtcPort   MediaMTX's WHEP port (127.0.0.1)
 * @param {number} o.iceTcpPort   MediaMTX's ICE-TCP port (127.0.0.1)
 * @param {string} o.auth         Authorization header for MediaMTX
 * @param {string} o.path         MediaMTX path to offer ("commentary")
 * @param {number} o.httpPort     LAN port for the page and WHEP
 * @param {number} o.relayPort    LAN port for the media
 * @param {string} o.key          required in every URL
 * @param {(m: string) => void} o.log
 */
export function startLanWebrtc({ webrtcPort, iceTcpPort, auth, path, httpPort, relayPort, key, log }) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    try {
      if (url.pathname === '/time') return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ now: Date.now() }));
      if (url.searchParams.get('k') !== key) return res.writeHead(403, { 'content-type': 'text/plain' }).end('Wrong or old link');
      if (url.pathname === '/whep' && req.method === 'POST') {
        let body = '';
        for await (const c of req) body += c;
        const r = await fetch(`http://127.0.0.1:${webrtcPort}/${path}/whep`, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/sdp' }, body });
        let sdp = await r.text();
        if (r.ok) {
          // Media over TCP only, to the relay, at the address this viewer reached us on.
          const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
          sdp = sdp
            .split('\r\n')
            .filter((l) => !(l.startsWith('a=candidate:') && / udp /i.test(l)))
            .map((l) => (l.startsWith('a=candidate:') ? l.replace(/127\.0\.0\.1 \d+ typ host/, `${host} ${relayPort} typ host`) : l))
            .join('\r\n');
        }
        return res.writeHead(r.status, { 'content-type': 'application/sdp' }).end(sdp);
      }
      if (url.pathname === '/' && req.method === 'GET') {
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page(path));
      }
      res.writeHead(404).end();
    } catch (err) {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end(String(err.message ?? err));
    }
  });
  server.on('error', (err) => log(`[webrtc] LAN page: ${err.message}`));
  server.listen(httpPort, '0.0.0.0');

  const open = new Set();
  const relay = net.createServer((sock) => {
    const up = net.connect(iceTcpPort, '127.0.0.1');
    sock.setNoDelay(true);
    up.setNoDelay(true);
    sock.pipe(up).pipe(sock);
    const close = () => {
      sock.destroy();
      up.destroy();
      open.delete(close);
    };
    open.add(close);
    sock.on('error', close);
    up.on('error', close);
    sock.on('close', close);
    up.on('close', close);
  });
  relay.on('error', (err) => log(`[webrtc] LAN media relay: ${err.message}`));
  relay.listen(relayPort, '0.0.0.0');

  const urls = lanAddresses().map((ip) => `http://${ip}:${httpPort}/?k=${key}`);
  log(`[webrtc] commentary on the local network: ${urls.join('  ') || '(no network address found)'}`);
  return {
    urls,
    stop: () => {
      server.close();
      relay.close();
      server.closeAllConnections?.();
      [...open].forEach((close) => close());
    },
  };
}
