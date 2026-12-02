<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Reply to the gateway team (OLC) — 2026-11-04

Answers to the notes on running OLC's "WebRTC gateway" production type against the 2110 platform.
The contract itself is [WEBRTC-GATEWAY.md](WEBRTC-GATEWAY.md).

---

Hi! Thanks, answers in order:

## 1 + 2. Camera on/off

Turning the camera on or off does **not** start a new WHIP session today, because there is no camera toggle at
the desk: "Send camera" is chosen once before Join, and without it the offer stays audio-only for the whole
session.

The mid-session picture changes we do have (test picture, Time QR code, loopback) already use `replaceTrack` on
the existing video sender, with no renegotiation.

Your proposal is good and we'll do it: when the production allows commentator video, the WHIP offer will always
carry a sendonly video transceiver, with the camera or a placeholder swapped in by `replaceTrack`. Audio-only
productions keep today's audio-only offer.

Make-before-break on your side is welcome. We only re-POST after a failed or closed connection, or after 5 s in
"disconnected".

## 3. CORS and origins

Origins the page runs on:

- Deployed: `https://<your-commentary-server>`
- Local testing: `http://localhost:8080`

What the page sends and reads:

- `POST` with `Content-Type: application/sdp` (so the browser sends a preflight).
- `Authorization: Bearer …` only when a token is set.
- `DELETE` on the `Location` URL when leaving.
- It reads only the answer body (SDP) and `Location`. No ETag or Link, no PATCH, no trickle ICE.

Please expose `Location`.

Two things that will matter on the LAN:

- **https is required.** The page is served over https, so Chrome blocks calls to a plain `http://192.168…`
  gateway (mixed content). Our server therefore only accepts https gateway URLs, except `localhost`. You'll need
  https with a certificate the browser trusts for that hostname (or we run the commentary server locally on
  `http://localhost`).
- **Chrome's local-network check.** A public https page calling a private IP triggers it: answer preflights with
  `Access-Control-Allow-Private-Network: true`, and the commentator may get a one-time "allow local network"
  prompt.

## 4. PGM picture-in-picture

The PGM must be **picture only**: sound from the small picture would only confuse the commentators. From now on
the page's WHEP offer for the PGM has a single `recvonly` **video** m-line and no audio m-line at all, so please
answer it with video only.

The main incoming stream is different: it is offered as video + audio, and it does need audio (that is what the
commentator hears). An answer for it with only one of the two active is handled; the leg counts as running on its
first track.

## 5. Bearer token

Leave it empty: no `Authorization` header is sent, and the field is optional in the producer form.

## 6. Delay measurement

The switches are on the commentator page under *Connection details*. The producer can use them by opening the
commentator page with **Open here** on their own computer.

- **Test tone:** replaces the mic with a 1 kHz beep on every 10th second of the commentator computer's wall clock
  (sent while TALK is on), and the camera with a white flash at the same moments. For a ≤ 80 ms target, that
  computer's clock error matters (we've seen 30–50 ms off). `test/fake-gateway.mjs --measure` shows how we time it.
- **Loopback (best for you):** sends the incoming stream back over WHIP instead of the mic (and camera). Compare
  what you send out on WHEP with what comes back on WHIP: the whole round trip, measured on your PTP clock, with
  no clock sync needed.
- **Time:** replaces the camera with a QR code and NTP time, read with `<server>/latency` on a phone, for the
  picture's delay.

Note that the commentary WHIP stream is continuous: it carries silence while the commentator is off air,
coughing or on intercom.
