<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# WebRTC gateway contract (SMPTE 2110 ⇄ WHIP/WHEP)

What a remote gateway must offer so the commentator page can use it the way it uses an SRT production: the
gateway takes a 2110 production, decides which signals go out as WebRTC, and turns the commentary that comes
back into 2110. The commentator's browser connects **straight to the gateway**: no Local commentary, nothing
installed on the commentator's computer.

The commentator side always calls out; the gateway is the server for both directions. That is what makes it
work for a commentator behind any home or office NAT.

```
2110-20/-30 ──► gateway ──WHEP──► commentator page     incoming stream (picture + sound), several viewers
2110-20     ──► gateway ──WHEP──► commentator page     PGM for the picture-in-picture (optional)
2110-30     ◄── gateway ◄──WHIP── commentator page     commentary, one endpoint per commentator position
```

Status: the app side is built (production kind **WebRTC gateway**, next to *EOLPC* and *Local SRT*) and tested
against a stand-in gateway, [test/fake-gateway.mjs](../test/fake-gateway.mjs). Not yet tried with the real gateway. Words in capitals (MUST, SHOULD, MAY) as in RFC 2119.

---

## 1. Endpoints

The app stores **full URLs**, entered by the producer per production, so paths are up to the gateway. This
layout is a suggestion:

| Purpose                    | Method + URL                          | Direction       | Sessions at once |
|----------------------------|---------------------------------------|-----------------|------------------|
| Incoming stream            | `POST /whep/program`                  | gateway → page  | many (one per commentator, plus spares) |
| PGM (optional)             | `POST /whep/pgm`                      | gateway → page  | many             |
| Commentary, position *n*   | `POST /whip/commentary/<n>`           | page → gateway  | **one** (see §4) |
| End a session              | `DELETE <Location from the POST>`     |                 |                  |
| Trickle ICE (optional)     | `PATCH <Location>`                    |                 |                  |
| Health (optional)          | `GET /health` → `200 {"ok":true}`     |                 |                  |

A gateway that runs several productions at once gives each its own URLs (e.g. `/p/<production>/whep/program`).

## 2. Signalling: what the page sends

WHIP is RFC 9725, WHEP is draft-ietf-wish-whep. The page's client ([src/whip-whep.ts](../src/whip-whep.ts)):

- `POST` with `Content-Type: application/sdp`, body = a **complete SDP offer**. The page waits for ICE
  gathering (up to 2 s) and does **not** trickle, so all its candidates are in the offer. The gateway MUST
  accept non-trickle offers; PATCH support is optional.
- `Authorization: Bearer <token>` when the producer entered a token for that URL.
- Expects **`201 Created`** with `Content-Type: application/sdp`, the **SDP answer** in the body, and a
  **`Location`** header (absolute or relative) naming the session. Any non-2xx status counts as a failure, and
  the response body is shown to the commentator, so make it a short readable reason.
- On leave: `DELETE <Location>` with the same bearer token. The page also just closes the peer connection
  when a tab dies, so the gateway MUST time sessions out by itself (ICE consent freshness, RFC 7675, or no
  RTP for ~10 s).
- WHEP offers have two `recvonly` transceivers, **video first, then audio**, `bundlePolicy: max-bundle`.
- WHIP offers have one `sendonly` audio track, plus one `sendonly` video track when the commentator has a
  webcam on. The gateway MUST accept both shapes.
- The page re-POSTs after a failure or drop (new session, new `Location`); the gateway MUST NOT require a
  DELETE before a new POST.

### Errors

| Status | When                                                          |
|--------|---------------------------------------------------------------|
| 401    | token missing or wrong                                        |
| 404    | endpoint unknown (e.g. production not loaded)                 |
| 409    | WHIP endpoint busy, only if you choose to refuse instead of replace (§4) |
| 503    | the source isn't there (no 2110 flow) — page retries          |

## 3. Browser-facing HTTP

The commentator page is served over **https** (`https://…osaas.io` in production, `http://localhost:8080` in
development). Therefore:

- The gateway MUST serve **HTTPS with a certificate browsers trust** (not self-signed). An https page cannot
  call a plain-http gateway (mixed content), and calls into private addresses trigger Chrome's Local
  Network Access prompt.
- **CORS** on every endpoint and every `Location` URL:
  - answer `OPTIONS` preflight with `204`
  - `Access-Control-Allow-Origin`: the app's origin (configurable list; reflecting any origin is acceptable
    when bearer tokens are required)
  - `Access-Control-Allow-Methods: POST, PATCH, DELETE, OPTIONS`
  - `Access-Control-Allow-Headers: Authorization, Content-Type, If-Match`
  - `Access-Control-Expose-Headers: Location, Link, ETag`

## 4. Sessions

- **WHEP**: any number of viewers per endpoint; each gets the same encode (encode once, fan out; no
  per-viewer transcoding).
- **WHIP commentary**: one publisher per position. A new POST for a position **replaces** the earlier
  session (closes it) instead of refusing it: a commentator who reloads the page must get back on air at
  once, and the old session may still look alive for several seconds.
- Ending a WHIP session MUST NOT stop the 2110-30 output: while no one publishes, the gateway sends
  **silence** on the commentary flow (and black / a slate on video, if it has a video output).

## 5. Media

### To the page (WHEP)

| | Requirement |
|---|---|
| Video codec | **H.264**, constrained baseline or main, **no B-frames**, `packetization-mode=1`. VP8 MAY be offered too. Not HEVC/AV1 (not decodable in every browser). |
| Video format | 1280×720 default, 1920×1080 optional, progressive, 25 or 50 fps (deinterlace 1080i). |
| Keyframes | GOP ≤ 1 s, and an **IDR** within one frame of a PLI/FIR (a new viewer must see a picture at once). Real IDRs, not just I-frames. |
| Bitrate | about 2–4 Mb/s at 720p, 4–8 Mb/s at 1080p (incoming); about 1–1.5 Mb/s at 360p (PGM). |
| Audio | **Opus 48 kHz**, stereo, 20 ms frames (10 ms SHOULD be supported), `useinbandfec=1`, no DTX. |
| A/V sync | RTCP sender reports with a shared NTP clock for audio and video (otherwise lip sync drifts). |
| Audio source | the 2110-30 channels the gateway's configuration picks for this stream. |
| PGM | video only, never audio (sound from the small picture would confuse the commentator). The page's WHEP offer for the PGM has a single `recvonly` video m-line and no audio m-line; answer with video only. |

### From the page (WHIP)

| | What arrives |
|---|---|
| Audio | Opus 48 kHz. The page asks for mono (`stereo=0` in its offer by default), in-band FEC, no DTX, up to 128 kb/s. The answer SHOULD keep `stereo=0` if the gateway wants mono; otherwise return Opus without it. Do **not** answer with another codec. |
| Video | only with a webcam: whatever Chrome/Edge/Firefox pick from your answer's list; accept **VP8 and H.264**. Up to 1280×720 at the camera's rate. |
| Into 2110-30 | 48 kHz L24, the gateway's choice of channel layout (mono, or mono copied to L/R). Packet time 1 ms (or 125 µs) per ST 2110-30 conformance level. |
| Timing | the gateway resamples to the PTP-locked 2110 clock (asynchronous sample-rate conversion), and keeps its jitter buffer small: target **≤ 60 ms**, adaptive, drop rather than grow. |
| Gaps | packet loss → Opus PLC/FEC; publisher gone → silence (§4). |

## 6. ICE and network

- The gateway MUST have candidates the open internet can reach: a **public IP** (or a 1:1 NAT with the public
  address announced as a host candidate). ICE-lite is fine for a server.
- It SHOULD also offer **ICE over TCP** on a fixed port (ideally 443) for commentators on networks that block
  UDP; the page's browsers take TCP candidates.
- If neither works for a site, the producer can enter a **TURN** server in the app (planned, see §9); the
  gateway itself doesn't need to know about it.
- Keep all media on a small fixed UDP port range (or a single muxed port) so firewalls can be opened for it.
- DTLS-SRTP as in any WebRTC stack. The gateway MAY send `Link: <turn:…>; rel="ice-server"` headers (RFC 9725
  §4.6); the page ignores them for now.

## 7. Delay

Targets from the 2110 essence to the commentator's ears and back (excluding network travel):

| Path | Target |
|---|---|
| 2110 → encode → packetised (incoming stream) | ≤ 100 ms |
| WebRTC → decode → 2110-30 (commentary) | ≤ 80 ms (incl. jitter buffer) |

For comparison, the Local SRT chain measures about 0.45 s end to end with a 200 ms SRT latency.

The app's measuring tools work unchanged:
- the commentator page's **test tone** (1 kHz beep on every 10th second of the wall clock) and **test
  picture** (white flash on every 10th second);
- the server's **`/clock`** and `/time` (NTP-style sync).

A gateway with a burned-in wall clock on the incoming stream (optional) makes the incoming delay readable
from one screenshot.

## 8. Security

- Every endpoint SHOULD require a bearer token. The app keeps the tokens on the server and hands them only to
  commentator pages with a valid link, so a token per production (or per position for WHIP) is enough.
- Tokens are compared in constant time; failures don't say which part was wrong.
- No credentials in URLs (they end up in logs and browser history).

## 9. What the app does

- New transport **WebRTC (WHIP/WHEP)** on the producer form: Incoming stream WHEP URL + token, optional PGM
  WHEP URL + token, Commentary WHIP URL + token per position (a new position copies the previous one with the
  next number), optional TURN server, preview/decoder delay like the SRT form.
- Intercom, PiP, fullscreen, Stop, statuses (*Running* once a page receives the incoming stream), the test
  tone, test picture and `/clock` work as for Local SRT.
- Each leg (incoming, PGM, commentary) reconnects by itself, waiting 1, 2, 4 … up to 10 s between attempts;
  a connection "disconnected" for 5 s is opened again.
- A stand-in gateway, [test/fake-gateway.mjs](../test/fake-gateway.mjs) (`npm run fake-gateway`), follows this
  contract on one computer; `npm run test:webrtc-gateway` runs the page against it in a real browser. The
  stand-in is also a working example of the signalling side (CORS, token, Location, 503 without a signal).
- Not done yet: `--check` (preflight) calling the gateway's `GET /health`.

## 10. Testing the gateway before the app supports it

- **Against the app on one computer:** run the server locally, plan a *WebRTC gateway* production with
  `http://localhost:…` addresses (accepted for localhost only) and open a commentator link as `http://localhost:…`.
- **WHEP out:** any WHEP player, e.g. `gst-launch-1.0 whepsrc whep-endpoint=… ! decodebin ! autovideosink`,
  or a browser page using the same calls as [src/whip-whep.ts](../src/whip-whep.ts). Check CORS by running that
  page from another origin.
- **WHIP in:** OBS 30+ (*Stream → WHIP*, bearer token), GStreamer `whipclientsink`, or ffmpeg's WHIP muxer;
  check that a second publish to the same position replaces the first.
- Check the shapes the page actually sends: audio only, audio + VP8, audio + H.264, all without trickle.
