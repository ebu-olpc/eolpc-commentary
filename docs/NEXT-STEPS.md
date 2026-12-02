<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Next steps

## Continue here (paused 2026-11-01)

Done since 2026-10-31 (all on `main`): Restart / Shut down buttons on the unit, sidetone and *Hear <partner>* at the desk for two, the Time picture + Finnish NTP time + the `/latency` reader, the unit's Finnish keyboard, RØDECaster Mic 1 / Mic 2 only with a RØDECaster, and the guides (unit/INSTALL.md, docs/GUIDE-PRODUCER.md, docs/GUIDE-COMMENTATOR.md). Confirmed by the user on rcu01: two separate USB headsets at a desk for two, the power buttons, "@".

Next:
1. **Measure the video delay for real:** Time on the commentator page → vMix → `/latency` on a phone (Android and iPhone), with Calibrate. Check `/time` on the deployed server says `"synced": true` (UDP 123 from OSC).
2. **RØDECaster on rcu01:** plug it in and check *RØDECaster Mic 1 / Mic 2* appear on AUX2 / AUX4 (tested only with a stand-in so far).
3. **Stream Deck on the unit:** re-import `commentary-decks.companionconfig` (the per-commentator tints came after the first import), and try the layout picker, the line pages and the knobs with real intercom lines.
4. **Build rcu02 from unit/INSTALL.md alone,** and fix whatever the guide misses.
5. **Other audio mixers** (the plan from 2026-10-31): the Elgato Wave XLR Pro when it arrives; check what PipeWire sees, one clock or several, headphone routing.
6. **Unit load:** 720p preview and the VAAPI encoder for Local commentary.
7. **EOLPC with two guests** at the desk for two; the real WebRTC gateway when the team's runs.

Older open items are in §4–5 below and in the log in [CLAUDE.md](../CLAUDE.md).

Status as of 2026-10-16:
- The app works locally against our EOLPC and Open Intercom instances.
- The code is in a private GitHub repository.
- The automatic production setup and the access model are covered by tests against fake backends, but have not yet been run on OSC.

## 1. Deploy to OSC (one Web Runner instance for all shows)

1. **Create a GitHub token** that can read the private repository: a fine-grained token with *Contents: read*, for this repository only.
2. **Create a parameter store** (an *App Config Service* instance) with the values below. See the README for details.
   - `EOLPC_URL`
   - `INTERCOM_URL`
   - `OSC_PAT` (a long-lived token, stored as a secret)
   - `INSTANCE_SECRET` (stored as a secret)
   - `PRODUCTIONS_DB_URL`, `PRODUCTIONS_DB_USER`, `PRODUCTIONS_DB_PASSWORD` (the `commentary` CouchDB; password as a secret)
   - Producer sign-in with your organisation's Google Workspace: `OIDC_ISSUER=https://accounts.google.com`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (secret), `OIDC_NAME=Google`, `PRODUCER_EMAILS=@<your-domain>`, `PRODUCER_TIMEZONE=Europe/Helsinki`. Ask your IT for an OAuth client (Web application, user type *Internal*, scopes `openid email profile`) with the redirect URIs `https://<instance address>/auth/callback` and `http://localhost:8080/auth/callback`.
3. **Create a Web Runner instance:**
   - **Name:** e.g. `commentary`. Productions are named on the producer page, not after the instance.
   - **SourceUrl:** `https://github.com/<owner>/eolpc-commentary.git` (the repository the app is deployed from)
   - **GitHubToken:** the token from step 1
   - **OscAccessToken:** your OSC token
   - **ConfigService:** the parameter store from step 2
4. **Open the instance log** and follow the `Producer page:` link. Plan a test production and press **Prepare now**; the log shows `[production] [<name>] Created …` lines.

## 2. Verify on the first deployment

- [ ] **Producer sign-in with Google** works at the instance address; an account outside your domain is refused; the emergency link from the log still works.
- [ ] **A commentator link opens without an OSC login**, in a private browser window on a computer that is not logged in to OSC. Web Runner apps are expected to be public; this has not been confirmed.
- [ ] **The setup** created the EOLPC production (sources, clips, DSK graphics, PiP count and guest slots) and the intercom production and lines, with the production's name. Check it in Studio: PiP count set through the API, and the DSK graphic shown.
- [ ] **Automatic deletion** removed a test production (set its date 8 days back) together with its EOLPC and intercom productions.
- [ ] **Intercom rate limit with two shows at once.** All sessions share the server's IP; ask Eyevinn about `trustProxy` before running parallel shows.
- [ ] **A commentator can join, go on air and use talkback.** The producer hears them in EOLPC Studio and on the intercom line.
- [ ] **Companion buttons work through the OSC address,** including tally feedback after a few minutes idle. This checks that WebSockets survive the OSC ingress.
- [ ] **Links still work after a restart** of the instance. If they don't, set `INSTANCE_SECRET` in the parameter store.
- [ ] **A commentator at another site:** latency of the program return and talkback feels acceptable.

## 3. Before making the repository public

- [ ] Decide the copyright holder and add `LICENSE`. MIT is suggested, matching Eyevinn's EOLPC and Open Intercom repositories.
- [ ] **Revoke the OSC token that was shared during development** and create a new one.
- [ ] **Remove `OSC_PAT` from the EOLPC Studio instance's settings** if Studio does not need it. Studio currently publishes it in its `/env-config.js` to anyone logged in to the tenant.
- [ ] Review the README and docs for Yle-internal details.
- [ ] Run a secret scan on the full git history: `git log -p | grep -E "eyJ[A-Za-z0-9_-]{20,}"` should print nothing.

## 4. Local SRT (vMix, OB van, encoder)

Built and tested on one computer with a test source in place of vMix (`npm run test:local-srt`). Still to do:
- [ ] **With a real vMix:**
  - program in and commentary out, with a passphrase and a StreamID
  - an H.265 source
  - Decoder delay
  - commentary on audio track 2
  - webcam
  
  Compare the feel with an EOLPC production, using **Show this computer's clock** against a vMix clock title.
- [ ] **On a commentator laptop without NVIDIA:** Intel QSV, AMD AMF or x264. Watch the CPU and the "cannot keep up" warning. Check that the switch to x264 happens if the browser cannot decode the hardware encoder's video.
- [ ] **From the deployed https site:** check that Chrome's Local Network Access prompt appears once and that the page then reaches `http://127.0.0.1:8930`.
- [x] **Packaging without Node.js:** one program file per system (`npm run local-commentary:package`, see `local-commentary/README.md`). Windows x64 and Linux x64/arm64; it installs itself per user and fetches MediaMTX (and ffmpeg on Windows).
- [ ] **Signing:** ask your IT for code signing (Authenticode) of `LocalCommentary-windows-x64.exe`, and whether unsigned per-user programs are allowed at all (AppLocker / SmartScreen). Until then, SmartScreen asks *Run anyway*.
- [ ] **Offer the program file from the server:** the commentator page offers the download when Local commentary is not installed, and an update when the server has a newer one.
- [ ] **Linux program file on the real Ubuntu machine:** the Start button through `xdg-mime`, with a real production.
- [ ] **macOS program file:** build and sign it on a Mac (`codesign --sign -` after the injection), with the AppleScript link handler from `install-macos.sh`.
- [ ] **macOS and Linux:** written but not run yet. On a Mac:
  - `sh install-macos.sh`, then **Start Local commentary** (allow it to control Terminal)
  - check that VideoToolbox is chosen as the encoder
  - `npm run test:local-srt -- --hevc`
  
  On Linux: `sh install-linux.sh`, the Start button (xdg-mime), and the same test.
- [ ] **Faster reaction to a dropped link:** the page now shows it after about 8 s (SRT peer-idle timeout), and the picture returns about 6 s after the source comes back.
- [ ] **A desk with several commentators on one computer:** Local commentary handles one session at a time.

## 5. Known limitations and ideas

| Topic | Today | Possible improvement |
|---|---|---|
| Intercom rate limit | intercom-manager allows 10 joins and heartbeats per minute per IP address. All sessions come through the server's IP, so the limit is about 6 sessions per intercom instance. Each commentator has one session per line, so 2 commentators with 2 lines fit. | Ask Eyevinn to enable `trustProxy` in intercom-manager, or use one intercom instance per show |
| Remote commentators hearing each other | Through the program return, about 0.5 s late | EOLPC's planned `low-latency-minus` return |
| Desk with several commentators | One EOLPC channel for the whole desk | Send the desk in stereo, with two commentators on L/R |
| Producer login | Optional OpenID Connect sign-in (Google, Entra ID, …) with an email/domain allowlist; the producer key stays as the emergency key | OSC login, if OSC offers OpenID Connect |
| Audio-only guest slot | Not tested with EOLPC; *Send camera* is available as a fallback | Confirm with Eyevinn whether a guest slot needs video |
| EOLPC's built-in intercom | Not used. The app talks to intercom-manager directly. | Revisit if EOLPC's `INTERCOM_MANAGER_URL` becomes an OSC option |
| Local SRT in listener/rendezvous mode at the commentator | Opens a network port: Windows asks for a firewall rule (admin), and it rarely works from behind a home router | Use caller at the commentator and listener at the production |

## Running locally

Run `./start-local.sh`, or `start-local.cmd` on Windows.
- The first run asks for the EOLPC and intercom addresses and your OSC token, and saves them to `.env`, which is never committed.
- It then checks the connections, builds the app and starts it.
- `--setup` changes the settings; `--check` only tests the connections.

For a desk with several commentators at one RØDECaster Pro II, see [RODECASTER-PRO-II.md](RODECASTER-PRO-II.md).
