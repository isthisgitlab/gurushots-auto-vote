# GuruShots Auto Voter

[![Build Status](https://github.com/isthisgitlab/gurushots-auto-vote/actions/workflows/build.yml/badge.svg?branch=master&event=push)](https://github.com/isthisgitlab/gurushots-auto-vote/actions/workflows/build.yml)
[![Coverage Status](https://coveralls.io/repos/github/isthisgitlab/gurushots-auto-vote/badge.svg?branch=master)](https://coveralls.io/github/isthisgitlab/gurushots-auto-vote?branch=master)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Automated voting for GuruShots challenges. The same voting engine ships three ways: a desktop **GUI** (Electron), a **CLI** (`gurucli`), and an **Android** app (sideloaded APK) that keeps voting in the background.

> **⚠️ Unofficial app — use at your own risk.** GuruShots Auto Voter is an independent project. It is **not affiliated with, endorsed by or sponsored by GuruShots**; "GuruShots" is a trademark of its owner and is used here only to name the service the app works with. Voting automatically may break the GuruShots terms of use and can lead to account restrictions or suspension. You are responsible for how you use it.

**🇱🇻 [Dokumentācija latviešu valodā →](README.lv.md)**

## Table of Contents

- [⚠️ Single-Instance Warning](#️-single-instance-warning)
- [🚀 Features](#-features)
- [📥 Download & Install](#-download--install)
- [🎯 Quick Start](#-quick-start)
- [🔧 Usage guide](docs/usage.md)
- [🔒 Security](#-security)
- [📄 License & Support](#-license--support)

## ⚠️ Single-Instance Warning

**Run only ONE instance at a time** — one GUI **or** one web UI **or** one CLI **or** one phone, never several at once. Multiple instances hammer the GuruShots API in parallel and can cause:

- **Rate-limit errors** — GuruShots blocks your requests
- **Failed voting** — cycles stop working correctly
- **Account restrictions** — temporary limits on your account

If you hit a rate-limit error: stop every instance, wait 5–10 minutes, then start a single one.

The desktop app enforces this for GUI instances: launching it a second time focuses the already-running window instead of starting a new copy. It does not detect the CLI, the web UI or the Android app running alongside the GUI — the warning above applies to those combinations.

A phone paired through [Remote access](docs/usage.md#remote-access) is a remote for the one running desktop app, not a second instance. The Android app's own voting must stay off while it controls the computer: **Control my computer** stops it, and after **Disconnect** it stays off until you start auto-vote on the phone again.

## 🚀 Features

- **Automated voting** — votes your active challenges up to a configurable exposure target.
- **Exposure control** — per-challenge exposure trigger and optional separate target ("vote up to X%").
- **Last-minute push** — votes to 100% inside a configurable window before a challenge closes, and tightens the polling cadence automatically.
- **Final-window exposure** — a separate, usually lower exposure ceiling for a configurable window before close (default the final hour).
- **Boost** — auto-applies boost near the deadline, on a chosen entry slot. A boost due within 30 min goes out right away when the computer goes to sleep (desktop app; turn it off with Boost Before Sleep), and quitting while one is due asks first.
- **Turbo (earn + apply)** — auto-plays the mini-game to _earn_ turbo, then auto-_applies_ it to a chosen entry before the deadline.
- **Auto-submit** — submits photos into empty entry slots near the deadline, staggered to avoid vote dilution, with tag filters, your own **Chosen Photos** (with **Submit Only Chosen Photos**, auto-submit and auto-join enter only those), theme-aware photo selection double-checked by an on-device image model, and an emergency safety net.
- **Auto-join** — discovers open (un-joined) challenges and joins them automatically (off by default); once on it joins all of them by default, narrowed by an include/exclude challenge-type list or a challenge rule. Paid challenges are gated by per-challenge and per-cycle coin caps and never charged without a completed join. Manual joining is available too, via a collapsible "Discover" list in the GUI and the `discover`/`join` CLI commands. An optional setting joins challenges lasting less than 24 hours on the first eligible cycle.
- **Missions** — optional help with GuruShots' rotating missions (all off by default): saves each challenge's turbo for a "Win Turbo" mission without losing any, joins challenges early during a "Join challenges" mission, spends fills during a "Use Fill" mission, applies an available boost during a "Use a boost" mission, and votes on your challenges during a "Vote on photos" mission.
- **Bankroll display** — shows your keys / swaps / fills / coins next to the timer in the GUI and via the `bankroll` (alias `coins`) CLI command.
- **Per-challenge overrides** — every voting setting has a global default that any individual challenge can override.
- **Challenge rules** — rules that match challenges by title, challenge tag, type, photo count, length or close time (so they survive GuruShots' per-rotation challenge-ID changes), in an order you choose; each can assign a settings profile, switch auto-join / auto-submit, set join timing, and add auto-submit tags.
- **Profiles** — save a challenge's settings as a named profile (**Save current as profile**), edit it under Settings → Profiles, and apply it to a challenge or let a challenge rule assign it.
- **Scenarios** — your own multi-day plans for a challenge: phases with their own settings, and rules that enter photos, swap, boost, play turbo, wait or notify you at the times and conditions you choose. Built in a visual editor (or as JSON), shared as files, and previewed with a what-if simulation before they spend anything.
- **Desktop notifications** — optional warnings a few minutes before a boost, turbo or auto-submit, plus the messages your scenarios send.
- **Three platforms** — Electron GUI, `gurucli` command line, and an Android app that votes with the phone locked.
- **Remote access** — optional, off by default: control the running desktop app from a phone through a pairing link or QR code, with up to 3 phones at once. See [Remote access](docs/usage.md#remote-access).
- **Resilient API layer** — configurable timeout plus automatic retry/backoff on transient failures.
- **Quality-of-life** — a theme picker with all DaisyUI themes, English/Latvian UI, timezone display, mock mode for safe testing, and built-in update notifications.

## 📥 Download & Install

### Latest builds

**Latest Version: v1.17.4-beta.0**

#### 🖥️ GUI (recommended for most users)

| Platform          | Download                                                                                                                                                                                     | Size    | Type                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------- |
| **Windows**       | [📥 GuruShotsAutoVote-v1.17.4-beta.0-x64.exe](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-x64.exe)                 | ~270 MB | Portable Executable |
| **macOS (DMG)**   | [📥 GuruShotsAutoVote-v1.17.4-beta.0-arm64.dmg](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-arm64.dmg)             | ~310 MB | DMG Installer       |
| **macOS (APP)**   | [📥 GuruShotsAutoVote-v1.17.4-beta.0-arm64.app.zip](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-arm64.app.zip)     | ~335 MB | App Bundle (ZIP)    |
| **Linux (x64)**   | [📥 GuruShotsAutoVote-v1.17.4-beta.0-x86_64.AppImage](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-x86_64.AppImage) | ~270 MB | AppImage            |
| **Linux (ARM64)** | [📥 GuruShotsAutoVote-v1.17.4-beta.0-arm64.AppImage](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-arm64.AppImage)   | ~255 MB | AppImage            |

> **macOS:** Apple Silicon (arm64) only — there is no Intel (x86_64) build. The **DMG** is the simplest install; the **APP** zip is an alternative if you'd rather drop the bundle in yourself. If macOS downloads are pending, use the [latest stable release](https://github.com/isthisgitlab/gurushots-auto-vote/releases/latest).

> **Why the downloads are large:** every build (GUI, Android, and CLI) ships a ~200 MB image-recognition model (Google SigLIP, 8-bit quantized) plus its runtime. Auto-submit uses it to check that a photo actually shows the challenge's subject — see [Visual check](docs/usage.md#auto-submit-missing-entries). It runs entirely on your device: nothing is downloaded on first use, no API key or account is needed, and no photo is uploaded anywhere. Don't want it? Take a [lite build](#-lite-builds-no-image-model) instead.

#### 📱 Mobile (Android sideload — no Play Store)

| Platform                     | Download                                                                                                                                                             | Size    | Type       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------- |
| **Android (8.0+, sideload)** | [📥 GuruShotsAutoVote-v1.17.4-beta.0.apk](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0.apk) | ~160 MB | Signed APK |

The Android build is a Capacitor wrapper around the same React UI, plus a Kotlin plugin that runs voting cycles natively in the background via `AlarmManager` and a foreground service. Voting continues with the phone locked and the app swiped away from recents.

#### 💻 CLI (for power users / automation)

| Platform              | Download                                                                                                                                                     | Size    | Type                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------------------- |
| **macOS CLI**         | [📥 gurucli-v1.17.4-beta.0-mac](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/gurucli-v1.17.4-beta.0-mac)             | ~375 MB | Terminal Executable |
| **Linux CLI (x64)**   | [📥 gurucli-v1.17.4-beta.0-linux](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/gurucli-v1.17.4-beta.0-linux)         | ~355 MB | Terminal Executable |
| **Linux CLI (ARM64)** | [📥 gurucli-v1.17.4-beta.0-linux-arm](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/gurucli-v1.17.4-beta.0-linux-arm) | ~350 MB | Terminal Executable |

> There is no Windows CLI build — on Windows, use the GUI app above.

#### 🪶 Lite builds (no image model)

Every download above also comes as a **lite** build without the image model and its runtime: the macOS DMG shrinks from ~310 MB to ~130 MB and the macOS CLI from ~375 MB to ~140 MB. Everything else works the same — auto-submit skips the [visual check](docs/usage.md#auto-submit-missing-entries) and ranks photos without it, and Snap turbos, which need the model, are played with fixed answers only when `snapYesWithoutModel` is on. A lite GUI or Android install is only offered lite updates (the lite desktop app skips pre-releases).

| Platform                     | Download                                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Windows**                  | [📥 GuruShotsAutoVote-v1.17.4-beta.0-x64-lite.exe](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-x64-lite.exe)                 |
| **macOS (DMG)**              | [📥 GuruShotsAutoVote-v1.17.4-beta.0-arm64-lite.dmg](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-arm64-lite.dmg)             |
| **macOS (APP)**              | [📥 GuruShotsAutoVote-v1.17.4-beta.0-arm64-lite.app.zip](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-arm64-lite.app.zip)     |
| **Linux (x64)**              | [📥 GuruShotsAutoVote-v1.17.4-beta.0-x86_64-lite.AppImage](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-x86_64-lite.AppImage) |
| **Linux (ARM64)**            | [📥 GuruShotsAutoVote-v1.17.4-beta.0-arm64-lite.AppImage](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-arm64-lite.AppImage)   |
| **Android (8.0+, sideload)** | [📥 GuruShotsAutoVote-v1.17.4-beta.0-lite.apk](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/GuruShotsAutoVote-v1.17.4-beta.0-lite.apk)                         |
| **macOS CLI**                | [📥 gurucli-v1.17.4-beta.0-mac-lite](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/gurucli-v1.17.4-beta.0-mac-lite)                                             |
| **Linux CLI (x64)**          | [📥 gurucli-v1.17.4-beta.0-linux-lite](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/gurucli-v1.17.4-beta.0-linux-lite)                                         |
| **Linux CLI (ARM64)**        | [📥 gurucli-v1.17.4-beta.0-linux-arm-lite](https://github.com/isthisgitlab/gurushots-auto-vote/releases/download/v1.17.4-beta.0/gurucli-v1.17.4-beta.0-linux-arm-lite)                                 |

Prefer a specific version? Browse **[all releases](https://github.com/isthisgitlab/gurushots-auto-vote/releases)** or the **[latest release notes](https://github.com/isthisgitlab/gurushots-auto-vote/releases/latest)**.

### Install per platform

#### 🪟 Windows

1. Download the `.exe` above.
2. Double-click to run — no installation needed; it runs straight from the executable.
3. On first run it creates its config and logs under `%APPDATA%\gurushots-auto-vote\`.
4. If SmartScreen warns (the app is not signed by a publisher), choose **More info → Run anyway**.

#### 🍎 macOS

**Homebrew (Apple Silicon)**

```bash
brew tap isthisgitlab/gurushots-auto-vote https://github.com/isthisgitlab/gurushots-auto-vote
brew install --cask isthisgitlab/gurushots-auto-vote/gurushots-auto-vote
```

The app is ad-hoc signed. If macOS blocks it on first launch, see [Apple's instructions for opening an unnotarized app](https://support.apple.com/en-us/102445).

**Manual installation**

1. **DMG:** open the `.dmg`, drag the app to **Applications**, launch from there.
   **APP:** unzip the `.app.zip`, move the app to **Applications**, launch from there.
2. If you get a security warning (Gatekeeper), clear the quarantine flag in Terminal — for the GUI app:

    ```bash
    xattr -rd com.apple.quarantine /Applications/GuruShotsAutoVote.app
    ```

3. The first launch of this release asks for notification permission again: the app's identifier is `com.isthisgitlab.gurushotsautovote`, so macOS treats it as a new app. Allow notifications to keep the pre-deadline warnings.

**CLI on macOS:**

1. Download `gurucli-v1.17.4-beta.0-mac`.
2. `cd ~/Downloads`
3. Make it executable: `chmod +x gurucli-v1.17.4-beta.0-mac`
4. Clear the quarantine flag (browser downloads only): `xattr -d com.apple.quarantine ./gurucli-v1.17.4-beta.0-mac`
5. Run: `./gurucli-v1.17.4-beta.0-mac help`

The first time the CLI submits a photo, it unpacks its bundled image model and runtime (~560 MB) into `~/Library/Application Support/gurushots-auto-vote/vision/`. This happens once per version; after unpacking, a new version removes older copies that haven't been used in the last hour.

#### 🐧 Linux

**GUI (AppImage):**

1. Download the AppImage for your architecture.
2. Make it executable: `chmod +x GuruShotsAutoVote-v1.17.4-beta.0-*.AppImage` (or via file-manager → Properties → Permissions).
3. Run it: `./GuruShotsAutoVote-v1.17.4-beta.0-*.AppImage`

**CLI:**

1. Download `gurucli-v1.17.4-beta.0-linux` (or `-linux-arm`).
2. `cd ~/Downloads`
3. `chmod +x gurucli-v1.17.4-beta.0-linux`
4. `./gurucli-v1.17.4-beta.0-linux help`

The first time the CLI submits a photo, it unpacks its bundled image model and runtime (~550 MB) into `~/.config/gurushots-auto-vote/vision/`. This happens once per version; after unpacking, a new version removes older copies that haven't been used in the last hour.

#### 📱 Android (sideload)

The Android build is **not on Google Play** — install via direct APK download.

1. On the phone, open the [release page](https://github.com/isthisgitlab/gurushots-auto-vote/releases/tag/v1.17.4-beta.0) and tap `GuruShotsAutoVote-v1.17.4-beta.0.apk`.
2. Your browser warns before downloading an APK — tap **Download anyway**.
3. Tap the downloaded file from the notification shade.
4. Android prompts **Install unknown apps** — grant it to whichever app you downloaded with (Chrome / Files / etc.), then tap **Install**.
5. On first launch, grant both:
    - **Notifications** — for the persistent foreground notification that keeps voting alive while the app is closed.
    - **Disable battery optimization** (Settings → Apps → GuruShots Auto Vote → Battery → Unrestricted) — vendor battery savers (Samsung, Xiaomi, OnePlus…) otherwise kill the service.
6. Log in, tap **Start Auto Vote**. The persistent notification shows the last cycle time. You can swipe the app from recents — voting continues.

**Background limits:** vendor battery managers may still kill the service (whitelist the app per-vendor; link in Settings). The 1-minute last-minute cadence needs `SCHEDULE_EXACT_ALARM` (auto-granted on Android 13+, manual on Android 12).

With **Stay Logged In** off (the default) and auto-vote off, reopening the app after it was killed asks for a login again. Armed auto-vote keeps the session — that is what keeps background voting alive.

## 🎯 Quick Start

### Browser bookmarklet

Auto-vote in a signed-in GuruShots tab without installing the desktop app.

1. Open the [bookmarklet install page](https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/) and drag **GuruShots Auto Vote** to your bookmarks bar.
2. Sign in to GuruShots, open **Current challenges**, and click the bookmark.
3. Choose **Start**, review the limits, and confirm in the GuruShots tab. Keep the tab open while voting. Choose **Stop** to end the run.

The bookmarklet opens the app in the signed-in GuruShots tab. Use **Settings** to configure your account and challenges. Keep the tab open for automatic runs. The bookmarklet loads from GitHub Pages and runs without the desktop app. See the [usage guide](docs/usage.md#vote-from-gurushots) for details.

### GUI

1. **Log in** with your GuruShots email and password.
2. Pick a **theme/language** and whether to **stay logged in**.
3. Open **Settings** and set your global defaults (start with `exposure` and the boost/turbo timings).
4. Optionally open a challenge's **⚙️** to override settings just for that challenge.
5. Click **Start Auto Vote**.

### CLI

```bash
./gurucli-v1.17.4-beta.0-[platform] login    # authenticate once (saves a token)
./gurucli-v1.17.4-beta.0-[platform] run      # one full auto-strategy cycle (boost/turbo/auto-submit/threshold-aware vote)
./gurucli-v1.17.4-beta.0-[platform] start    # continuous voting (Ctrl+C to stop)
```

> Replace `[platform]` with `mac`, `linux`, or `linux-arm`. Run `help` to see every command.

### Web UI (from source)

The same interface can run in an ordinary browser tab instead of the desktop window, which is handy for browser automation such as Playwright. It needs a source checkout with Node.js 26.12.1+ and pnpm:

```bash
pnpm install
pnpm web                 # builds the UI, then serves it at http://localhost:4400/
pnpm web --port=5000     # another port (0 = any free port)
```

Open the URL it prints and log in as in the GUI. Auto-voting runs in that tab, so keep it open: closing the tab stops voting. It shares settings and login with the app and CLI run from the same checkout. It does not install updates; the update prompt opens the releases page instead.

For GUI and CLI instructions, voting rules, settings, logs, and troubleshooting, see the [usage guide](docs/usage.md).

## 🔒 Security

- All API calls use HTTPS.
- Credentials are redacted from logs — sensitive keys are masked before any log write.
- Your token is stored locally in the app's settings file (owner-only on desktop and the CLI; app-private storage on Android) and is sent only to GuruShots; settings and config never leave your device, except to a phone you pair through Remote access — and, when no direct connection is possible, across the public Nostr relays, encrypted with the pairing key.
- **What leaves your device:** requests to GuruShots (voting and your account data, photo thumbnails) and requests to GitHub (`api.github.com` and GitHub release downloads) to check for and download updates. With **Remote access off** (the default), nothing else is contacted, and the photo analysis runs on the device.
- **Remote access** (Settings → Application Settings → Remote access; off by default) lets a phone control the running desktop app through one permanent pairing link. Turning it on makes the app contact public Nostr relays (`wss://nos.lol`, `wss://relay.primal.net`, `wss://nostr.mom`, `wss://nostr.oxtr.dev`) to find the phone, and STUN servers (`stun:stun.cloudflare.com:3478`, `stun:stun.l.google.com:19302`) to connect. The relays see encrypted signalling and the IP addresses of both ends; the phone and the computer see each other's IP. When a direct connection is not possible, the relays also carry the app's own messages, encrypted with the pairing key: they see their timing and approximate sizes, keep them at least briefly, and any relay can record them. Someone who records them and later gets your pairing link can decrypt them; Reset pairing is the remedy. The same public key signs the signalling and these messages, so relays can link the two, and the phone listens on up to 3 relays, so it may download each message up to 3 times; the app processes it once. The computer listens on every relay. See [the threat model](docs/architecture.md#10-security-renderer--main--state-the-limits-dont-over-promise).
- Logging out removes only the login token. **Delete all local data** (Settings → Application Settings → About and data; CLI `reset-data --yes`) removes everything the app stores in its data folder, browser storage included — see [where your data is stored](docs/usage.md#️-where-your-data-is-stored--how-to-erase-it).
- Error messages don't expose sensitive information.
- The web UI (`pnpm web`) listens only on this computer (localhost), refuses requests from other websites, and has no password of its own — instead each run generates a random token that every request must carry. Open the exact URL the command prints (it ends in `#t=<token>`); the tab keeps the token for as long as it stays open, so a reload works, but the bare address opened in a new tab is refused, as is any page left open from an earlier run (start `pnpm web` again and open its new URL). Never expose its port to a network.
- The auto-submit image check runs locally with a bundled model; it only downloads your own photo thumbnails from GuruShots and sends nothing to any other service.
- Desktop builds are not signed by a publisher, so updates are trusted on the strength of the project's GitHub releases. See [accepted limits](docs/architecture.md#10-security-renderer--main--state-the-limits-dont-over-promise).
- **Verify a download** (GitHub CLI, signed in): `gh attestation verify <file> --repo isthisgitlab/gurushots-auto-vote --signer-workflow isthisgitlab/gurushots-auto-vote/.github/workflows/build.yml` checks that a binary or APK was built by this project's release workflow.
- **Report a vulnerability** privately, as described in [`SECURITY.md`](SECURITY.md) — not in a public issue.
- Third-party software and data the app includes, with their licenses: Settings → Application Settings → About and data, or `licenses` in the CLI.

## 📄 License & Support

Licensed under the **Apache License 2.0**. Anyone who redistributes the code or a derived work must keep the attribution in [`NOTICE`](NOTICE), as the license requires.

For help, check [Troubleshooting](docs/usage.md#-troubleshooting) first, then [open an issue](https://github.com/isthisgitlab/gurushots-auto-vote/issues). Security problems go to [`SECURITY.md`](SECURITY.md) instead, not to a public issue.

If this tool is useful to you, you can support development:

**Donate**: [donatr.ee/isthisgitlab](https://donatr.ee/isthisgitlab/)

![QR code for https://donatr.ee/isthisgitlab/](docs/donate-qr.svg)

---

**Unofficial:** this application is not affiliated with, endorsed by or sponsored by GuruShots, and "GuruShots" is a trademark of its owner. Automating votes may violate the GuruShots terms of use and can lead to account restrictions or suspension. Use it at your own risk.
