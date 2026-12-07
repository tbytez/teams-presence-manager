# Teams Presence Manager

A Rust/Tauri desktop app that keeps your Microsoft Teams presence aligned with your schedule — recurring work hours, one-time events, manual overrides, and optional prayer-time automation. It lives in the system tray and updates itself.

Based on the Microsoft Graph auth/presence patterns of [`osodevops/ms-teams-cli`](https://github.com/osodevops/ms-teams-cli) (MIT, attribution in `LICENSE-ms-teams-cli`), narrowed to the minimum presence scopes.

## How it works

```mermaid
flowchart LR
    subgraph app["Teams Presence Manager — system tray"]
        direction TB
        rules["Fixed rules<br>weekdays or one-time dates"] --> scheduler["Scheduler<br>ticks every 4 minutes"]
        prayer["Prayer windows<br>offline solar calculation"] --> scheduler
        manual["Pause / manual override"] -.->|"suppresses"| scheduler
    end
    scheduler -->|"setPresence — application session"| graph["Microsoft Graph"]
    graph --> teams["Your Teams status<br>as others see it"]
```

At every tick, the scheduler decides what should happen — highest priority first:

```mermaid
flowchart TD
    tick["Scheduler tick"] --> paused{"Paused?"}
    paused -->|"yes"| nothing["Nothing — presence stays exactly as you left it"]
    paused -->|"no"| override{"Manual override active?"}
    override -->|"yes"| leave["Leave the manual presence alone"]
    override -->|"no"| window{"Inside a scheduled window?"}
    window -->|"yes — highest priority wins"| write["Write that presence, refresh every 4 min"]
    window -->|"no"| outside{"Outside-window action"}
    outside -->|"fallback"| fallback["Write fallback presence"]
    outside -->|"clear"| clear["Clear this app's presence session"]
```

Writes use `setPresence` (an application session), never `setUserPreferredPresence` — so the app coexists with your real activity instead of trampling it.

## Features

- **System-tray operation** — closing the window keeps it running; quick actions for pause/resume, Available/Busy/DND, quit. Tooltip shows presence + next change; icon turns red when writes fail
- **Pause/resume** — 30 min, 1 hour, until next window, or until tomorrow, with a persistent banner
- **First-run onboarding** — sign-in, timezone, prayer automation, work-hours preset, launch at login, test presence
- **Failure visibility** — notifications for auth expiry, repeated write failures, and recovery; stale-write warning in the dashboard
- **Weekly preview** — 7-day calendar with overlap/priority highlighting, rule templates, duplication, quick enable/disable
- **Prayer automation** — offline calculation (no API), Egyptian General Authority angles by default, per-prayer offsets/durations/presence, fully tunable
- **Light & dark themes** — follows the OS, one-click override
- **Automatic updates** — checks GitHub releases every 4 hours, cryptographically verifies, installs silently, restarts
- Secure token storage in the OS keychain/credential manager; device-code sign-in, no client secret

## Install

Download from [GitHub releases](https://github.com/tbytez/teams-presence-manager/releases/latest):

- **Windows** — `…_x64-setup.exe` (per-user install, no admin) or the portable `…_x64-portable.exe` (no install — copy and run)
- **macOS** — `…_aarch64.dmg`

Binaries are unsigned: expect SmartScreen ("More info → Run anyway") on Windows and right-click → Open on macOS. Once running, updates install automatically.

## Sign-in

Two options, both use the OAuth device-code flow with only `User.Read`, `Presence.Read`, `Presence.ReadWrite`, `offline_access`:

1. **Built-in public client** (default) — zero setup. Consent is granted to the ms-teams-cli app registration, controlled by its publisher. The OAuth flow is strictly between this app and Microsoft, but review that trust decision
2. **Your own app registration** (recommended for organizations) — create a public-client registration in Entra with those four delegated permissions, then uncheck "Use built-in public client" in the app and enter your client/tenant IDs

Corporate tenants: your organization may restrict consent to third-party apps — option 2 with IT admin approval is the answer.

## Teams limitations worth knowing

- The app must be running to write presence — enable launch at login
- Work/school accounts only; personal Microsoft accounts can't use `Presence.ReadWrite`
- A manually picked status in Teams can outrank the app session; calendar states ("in a meeting") can't be overridden via `setPresence`
- Presence sessions expire after 4 hours — the scheduler refreshes them while a window is active
- Teams clients poll, so writes take a few minutes to become visible to others

## Development

```bash
npm install
npm run tauri dev

# checks
npm run build
cd src-tauri && cargo fmt -- --check && cargo clippy --all-targets -- -D warnings && cargo test --all-targets
```

After editing the icon source (`app-icon.png`): `npx tauri icon app-icon.png`

## Packaging & releasing

- `./scripts/package-windows.sh` — cross-compiles the Windows NSIS installer from macOS (toolchain setup in the script header: rustup + cargo-xwin + llvm/lld + makensis)
- `./scripts/package-macos.sh` — `.app` + DMG
- `./scripts/release.sh` — builds both platforms, signs updater artifacts, publishes a GitHub release; running instances self-update within 4 hours. To ship: bump `version` in `tauri.conf.json` **and** `Cargo.toml`, commit, push, run the script

Auto-update verification uses a minisign key compiled into the app — updates stay trustworthy even though binaries aren't Authenticode-signed. The private key lives at `~/.tauri/teams-presence-manager.key` (never committed; **back it up** — losing it means installs can never update again).

For corporate signing (SmartScreen/AppLocker), `osslsigncode` signs Windows binaries on macOS — wire a `sign_command` into `tauri.conf.json` with a PFX certificate and a timestamp server.

## Notes

- Settings/state live in the OS config dir (e.g. `~/Library/Application Support/teams-prayer-presence/` on macOS); tokens never touch disk files
- Prayer times use a local PrayTimes-style solar calculation, regression-tested against published values within two minutes; use offsets to match your local authority
- Upstream `ms-teams-cli` was reviewed at v0.14.0: Microsoft-only endpoints, OS secure token storage, no telemetry — a point-in-time review, not a supply-chain audit
