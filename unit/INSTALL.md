<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Installing a commentary unit

A commentary unit is a mini PC that boots straight into the commentary app, full screen. Commentators plug in their sound card or headsets and a Stream Deck, open their link, and commentate. This guide takes a blank mini PC to a working unit. Allow about an hour.

How the unit works and what each part does is in [README.md](README.md).

## What you need

| | |
|---|---|
| Mini PC | Like rcu01: HP EliteDesk 805 G6 Mini (AMD Ryzen 3 PRO 4350GE, Radeon graphics, 8 GB RAM, 256 GB disk). Other x86-64 mini PCs with Intel or AMD graphics work too. A Raspberry Pi is too weak. |
| Screen, keyboard, mouse | For installing, and for the commentators. A Finnish keyboard works (the layout is set during installation). |
| Network | A cable for installing. At the venue: cable, Wi-Fi or a 5G router. |
| Sound | **RØDECaster Pro II** or **Elgato Wave XLR Pro** (one or two commentators), or one or two **USB headsets**, or a USB sound card. |
| Stream Deck | Optional. Stream Deck + XL, Stream Deck + or Stream Deck XL. |
| Camera | Optional. A USB webcam (e.g. Logitech C922), for commentator 1. |
| A USB stick | 4 GB or more, for the Ubuntu installer. |
| Another computer | To make the USB stick, and to reach the unit over SSH. |

Name units `rcu01`, `rcu02`, …: the name shows on the unit's screen and in the commentary app.

## 1. BIOS settings

Start the mini PC and enter its BIOS setup (HP: press **F10** at power-on).

- **Boot from USB:** allowed.
- **After power loss:** *Power on* (HP business PCs: *Advanced → Power-On Options → After Power Loss*). A unit then starts by itself when its power is switched on at the venue.
- **Secure Boot** can stay on.

## 2. Install Ubuntu Server

1. On the other computer, download **Ubuntu Server 24.04 LTS** (amd64) from ubuntu.com and write it to the USB stick (e.g. with balenaEtcher or Rufus).
2. Boot the mini PC from the stick and install:
   - **Language:** English. **Keyboard:** *Finnish* (or the layout of the keyboard that stays with the unit).
   - **Type of install:** Ubuntu Server (not the minimized one).
   - **Network:** the cable, automatic (DHCP).
   - **Storage:** use the entire disk.
   - **Profile:** your name, server name **`rcu01`** (or the next free number), user name **`rcu`**, a password you keep in the team's password store.
   - **SSH:** tick **Install OpenSSH server**.
   - **Featured server snaps:** tick **nothing**. The unit needs none of them (MicroK8s, for example, would use a gigabyte of memory).
3. Remove the stick when asked and let the unit restart. Log in as `rcu` on its screen and note its address: `ip -4 addr`. The examples below use `192.0.2.10`; use your unit's address instead.

## 3. Reach it from your computer

From your computer (PowerShell, Terminal or Git Bash):

```sh
ssh rcu@192.0.2.10
```

Optional but handy: copy your SSH key to the unit so no password is asked (`ssh-copy-id rcu@192.0.2.10`, or on Windows add your `id_ed25519.pub` to `~/.ssh/authorized_keys` on the unit).

Then, on the unit, let `rcu` use `sudo` without a password (the setup and remote support need it):

```sh
echo "rcu ALL=(ALL) NOPASSWD:ALL" | sudo tee /etc/sudoers.d/rcu
```

## 4. Install Companion (for the Stream Deck)

Plug in the Stream Deck first, then on the unit:

```sh
curl -fsSL https://raw.githubusercontent.com/bitfocus/companion-pi/main/install.sh | sudo bash
sudo systemctl start companion
sudo udevadm control --reload-rules && sudo udevadm trigger
```

The last line lets Companion open a Stream Deck that was already plugged in. Companion now starts with the unit; its admin page is `http://<unit address>:8000` from your computer.

Skip this step for a unit without a Stream Deck.

## 5. Run the unit's setup

Copy the `unit/` folder of this repository to the unit and run its setup there. From your computer, in the repository folder:

```sh
scp -r unit rcu@192.0.2.10:
ssh rcu@192.0.2.10
cd unit
sudo RCU_SERVER=https://<your-commentary-server> bash setup.sh
```

`RCU_SERVER` is the commentary server the unit belongs to. It is required. `RCU_TIMEZONE` sets the time zone (default `Europe/Helsinki`).

The setup takes 5–10 minutes. It installs the sound system, Google Chrome, the full-screen kiosk, Local commentary (downloaded from the server), the Restart / Shut down agent and the settings for the RØDECaster. It can be run again at any time: it rewrites only its own files.

When it says **Done**, restart the unit:

```sh
sudo reboot
```

The unit comes up on its start page: *Commentary unit rcu01*, the clock and the server's name, then the commentary app's start page.

## 6. Set up the Stream Deck in Companion

From your computer, open Companion at `http://<unit address>:8000`.

1. **Buttons → Import / Export → Import**, and choose `companion/commentary-decks.companionconfig` from this repository.
   - Take its pages **90–98** at the same numbers, and its **two connections** (`Open_Intercom` on port 12345 and `Open_Intercom_2` on port 12346).
   - The commentator page switches the deck between these pages by itself; don't move them.
2. **Surfaces:** set the Stream Deck's **rotation** to how it will stand: **0°** right side up, **180°** upside down (knobs on top).
3. If an `Open_Intercom` connection already existed, open it and set **WebSocket Bind Interface** to `127.0.0.1`.

Details are in [companion/README.md](../companion/README.md).

## 7. Set up the sound

### RØDECaster Pro II

On the RØDECaster's own screen, in its USB settings:
- **USB 1 output:** *Multitrack*, **post-fader** (the faders and channel mutes still work on what is sent).
- **USB input:** *Standard*.

For two commentators: put each one's return in their own headphone mix. Commentator 1 hears **USB Chat**, commentator 2 hears **USB Main**. Sidetone and hearing each other are done in the RØDECaster's mixes.

**Switch the RØDECaster on before the unit**, or restart the unit after switching it on.

### Elgato Wave XLR Pro

Linux cannot change the Wave's own mixer, so set it up once in **Elgato Wave Link** on a Windows or Mac computer; the Wave keeps the setup when it is moved to the unit.

- **Commentator 1:** a mix that contains the **SFX** channel and goes only to **Headphone 1**.
- **Commentator 2:** another mix that contains the **Voice Chat** channel and goes only to **Headphone 2**.
- **Sidetone (recommended):** XLR Mic 1 in commentator 1's mix, XLR Mic 2 in commentator 2's. To hear each other, add the partner's mic to each mix at a lower level.
- **Gain:** each XLR input's gain so that loud speech stays well below the top (it peaked at full scale on 2026-11-11 with XLR 2's gain too high).

Plug the Wave in before starting the unit. On the setup screen of a desk for two, the unit picks *Wave Mic 1 / Mic 2* and *Wave Headphone 1 / 2* by itself.

### USB headsets or a USB sound card

Nothing to set up. Plug them in **before starting the unit**. Each commentator picks their own headset on the setup screen, and turns up *Own mic (sidetone)* and *Hear <partner>* if they want them (both start muted).

## 8. Check the unit

On the unit's screen:

1. The start page shows **Commentary unit rcu01 · Restart unit · Shut down unit** at the bottom. (Don't test Shut down now.)
2. Type an **@** in the sign-in field (Finnish keyboard: **AltGr+2**).
3. Open a commentator link (the producer makes one; paste it under *Commentator?*). On the setup screen:
   - the microphones and headphones are listed (with a RØDECaster for two commentators: *RØDECaster Mic 1 / Mic 2*, *Chat / Main*; with a Wave XLR Pro: *Wave Mic 1 / Mic 2*, *Wave Headphone 1 / 2*);
   - Local commentary says it is **running** (for SRT productions).
4. Join. The program plays, the meters move when you talk, and the Stream Deck lights up (choose its layout under *Stream Deck (Companion)*).
5. Leave, then **Restart unit** (press twice): the unit restarts and comes back on its start page.

From your computer, all of this should answer:

```sh
ssh rcu@192.0.2.10
systemctl --user status local-commentary    # active (running)
systemctl status rcu-agent companion        # both active
wpctl status                                # the sound devices
```

## Updating a unit

- **The commentary app** is on the server: nothing to do on the unit.
- **Local commentary** updates itself from the server every time the unit starts.
- **The unit's own setup:** copy the new `unit/` folder and run `setup.sh` again (step 5), then reboot.
- **Ubuntu updates:** `sudo apt update && sudo apt upgrade`, then reboot. Do this between shows, not on show day.

## When something is wrong

| What you see | What to do |
|---|---|
| The microphone or headphone list is empty | Restart the unit. A device plugged in after the unit started, or a sound restart, can leave Chrome without devices. |
| The RØDECaster's headphones are missing from the list | It was switched on after the unit. Restart the unit. |
| No **@** (or other letters wrong) | The keyboard layout: on the unit, `sudo dpkg-reconfigure keyboard-configuration`, then restart the unit. |
| *Waiting for the network…* stays on screen | The unit can't reach the server: check the cable, Wi-Fi or 5G router. *Restart unit* and *Shut down unit* work on that screen too. |
| Local commentary is not running | It starts with the unit. Restart the unit; if it still isn't, `journalctl --user -u local-commentary` over SSH shows why. |
| The Stream Deck stays dark or shows other keys | In Companion: is the deck under *Surfaces*, are pages 90–98 there? On the commentator page, pick the layout again under *Stream Deck (Companion)*. |
| A commentator's sound breaks up | With a RØDECaster: make sure the setup has run on this unit (it keeps the RØDECaster's devices in step). Then tell the developers, with the time it happened. |
| The unit doesn't start when its power is switched on | The BIOS setting *After power loss* (step 1). |

Handy commands over SSH are in [README.md](README.md#handy-commands-as-rcu-over-ssh). On the unit's own keyboard, **Ctrl+Alt+F2** gives a text login (the kiosk stays on its own screen).
