# Teams Presence Manager

A Rust/Tauri desktop app that automates Microsoft Teams presence around your schedule. It supports recurring or one-time fixed windows, manual temporary overrides, fallback presence behavior, and optional prayer-time automation.

The implementation is based on the Microsoft Graph authentication and presence patterns in [`osodevops/ms-teams-cli`](https://github.com/osodevops/ms-teams-cli), narrowed to the minimum permissions needed for presence automation.

## Features

- System-tray background operation: closing the window keeps the app running in the tray, with quick actions to open the dashboard, pause/resume automation, set Available/Busy/Do-not-disturb, or quit. The tray tooltip shows the current presence and next scheduled change, and the icon turns red when presence writes are failing.
- First-class pause/resume automation: pause for 30 minutes, 1 hour, until the next scheduled window, or until tomorrow — with a persistent banner while paused and one-click resume.
- First-run onboarding: a short setup wizard covering Microsoft sign-in, timezone/location confirmation, optional prayer automation, a work-hours preset, launch at login, and an end-to-end test presence.
- Failure visibility and recovery: notifications when a scheduled presence is applied, when Microsoft authentication expires, and when repeated Graph writes fail; a stale-write warning in the dashboard when the last successful write grows old; automatic recovery detection and notification.
- Weekly schedule visibility: a next-7-days calendar previewing every scheduled window, overlap/conflict highlighting with priority explanation, reusable rule templates (work hours, lunch break, focus time, DND meeting block), rule duplication, and enable/disable controls directly from the overview.
- Microsoft device-code sign-in; no client secret is required.
- Secure token storage in the operating system keychain/credential manager.
- Custom fixed-time schedules, either recurring by weekday or one-time on an exact date/time (for example a launch event).
- Manual presence tests that temporarily pause automatic scheduling.
- Presence fallback outside scheduled windows, or automatic cleanup of this app's presence session.
- Optional prayer-time automation with:
  - Egyptian General Authority of Survey defaults: Fajr 19.5°, Isha 17.5°
  - Cairo and `Africa/Cairo` defaults, editable for another location
  - per-prayer enable/disable, minute offsets, durations, presence, and status-message templates
  - editable calculation angles, Asr shadow factor, Maghrib offset, Dhuhr adjustment, Isha interval, and high-latitude rule
- Light and dark themes: follows the operating system appearance by default, with a one-click override toggle in the header that persists across restarts.
- Optional launch-at-login registration; when enabled the app starts hidden in the system tray.
- Offline prayer-time calculation; no prayer-time API is called at runtime.
- Local settings and scheduler state in the OS config directory.
- **Automatic updates** — the app checks GitHub releases every 4 hours, cryptographically verifies downloads, installs them silently, and restarts itself.

## Important Microsoft Teams limitations

- The app must be running for the scheduler to write presence. Use the in-app “Launch at login” toggle after verifying the installed app.
- `Presence.ReadWrite` delegated access is for work or school accounts; Microsoft personal accounts are not supported by this Graph endpoint.
- Teams presence is aggregated across sessions. A user-selected preferred presence in Teams can outrank an application session.
- Teams clients poll presence updates, so a successful write can take a few minutes to become visible to other people.
- Calendar-derived states such as “in a meeting” and “out of office” cannot be directly overridden through `setPresence`.
- Microsoft Graph application presence sessions expire after at most four hours. The scheduler refreshes them while a rule is active.

## Sign-in choices

### Convenience: ms-teams-cli public app

By default the app uses the public Microsoft application ID embedded in `ms-teams-cli`:

`fba1b5d0-fdd0-4fe2-9729-9ccdc38f9595`

That client ID is not a secret. The OAuth device-code flow and tokens go directly between this app, Microsoft Entra ID, and Microsoft Graph; this project does not send tokens to the upstream repository owner. However, consent is still granted to an application registration controlled by the upstream publisher, so organizations should review that trust decision. For maximum control, use your own app registration.

This project requests only:

- `User.Read`
- `Presence.Read`
- `Presence.ReadWrite`
- `offline_access`

This is intentionally narrower than the upstream CLI's default Teams messaging scopes.

### Recommended for organizations: your own app registration

1. In Microsoft Entra admin center, create a public-client/native application registration.
2. Enable the device code flow if your tenant policy requires it.
3. Add delegated Microsoft Graph permissions: `User.Read`, `Presence.Read`, `Presence.ReadWrite`, and `offline_access`.
4. Uncheck the built-in app option in the app, enter your application (client) ID and tenant ID, save, then sign in.

No client secret is used or stored.

## Scheduling examples

- Recurring work hours: add a custom status rule, choose weekdays, start time, duration, and presence.
- A one-time launch/event: add a custom status rule, set the exact date and start time, choose the duration and presence, then save settings. The weekday checkboxes are ignored for one-time date rules.
- Prayer windows: enable prayer automation and adjust the per-prayer offsets or calculation angles as needed.

## Prayer calculation notes

The solar calculation is implemented locally in Rust using the PrayTimes-style solar-position approximation. The included regression test compares Cairo for 2026-12-06 against the published Aladhan Egyptian-method values within two minutes.

Calculated times can differ from a mosque timetable because of rounding, local conventions, safety minutes, or official announcements. Use the per-prayer offsets and calculation adjustments to match your local authority.

## Configuration and data storage

On macOS, settings are stored under:

`~/Library/Application Support/teams-prayer-presence/`

- `settings.json` — non-secret application settings
- `runtime.json` — scheduler bookkeeping
- Microsoft tokens — macOS Keychain / OS credential store, not the settings file

Settings writes are atomic and use owner-only permissions on Unix-like systems.

## Development

```bash
npm install
npm run tauri dev
```

Useful checks:

```bash
npm run build
cd src-tauri
cargo fmt -- --check
cargo clippy --all-targets -- -D warnings
cargo test --all-targets
```

The application icon source artwork is `artwork/icon.svg` (rendered to `app-icon.png`). After editing it, regenerate every platform icon with:

```bash
npx tauri icon app-icon.png
```

## Automatic updates

The app self-updates from GitHub releases. A background task checks the
latest release 60 seconds after launch and then every 4 hours; when a newer
version exists it is downloaded, verified against a minisign public key
compiled into the app, installed silently, and the app restarts into the new
version. You can also check manually in **Advanced → App updates**.

Because verification uses the bundled minisign key — not the operating
system's trust store — updates stay cryptographically trustworthy even though
the binaries themselves are not Authenticode/notarization signed. The private
signing key lives only on the build machine at
`~/.tauri/teams-presence-manager.key` (never committed; regenerating it means
existing installs can no longer update, so back it up).

One behavioral note for portable use: if you run the bare exe instead of the
installer, applying an update still runs the NSIS installer — the app
transitions into the standard per-user install layout. For corporate laptops
behind application whitelisting, updates are signed with the same key every
time, so a hash rule would need re-approval per release while a
publisher/path rule does not change.

## Packaging


### macOS (on this Mac)

```bash
./scripts/package-macos.sh
```

Builds the `.app` bundle and wraps it in a distributable DMG at `src-tauri/target/release/bundle/dmg/`. The DMG is assembled with plain `hdiutil` because Tauri's decorative DMG step drives Finder through AppleScript, which terminals without macOS automation permission cannot do. Local builds are ad-hoc signed and suitable for use on this Mac. Distribution to other Macs requires an Apple Developer signing identity and notarization; otherwise Gatekeeper may warn or block the app (recipients can bypass once with right-click → Open, or `xattr -dr com.apple.quarantine` on the copied app).

### Windows (cross-compiled from this Mac)

```bash
./scripts/package-windows.sh
```

Produces the NSIS installer `Teams Presence Manager_<version>_x64-setup.exe` under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. Windows installers are cross-compiled with cargo-xwin per [Tauri's cross-compilation guide](https://v2.tauri.app/distribute/windows-installer/) — no Windows machine or CI required. One-time toolchain setup (also documented in the script header):

```bash
brew install rustup llvm lld makensis
rustup target add x86_64-pc-windows-msvc
mkdir -p ~/.cargo/bin
ln -sf "$(brew --prefix rustup)/libexec/bin/rustup" ~/.cargo/bin/cargo
ln -sf "$(brew --prefix rustup)/libexec/bin/rustup" ~/.cargo/bin/rustc
```

plus the universal2 `cargo-xwin` binary from its [releases page](https://github.com/rust-cross/cargo-xwin/releases/latest) anywhere on `PATH`. Notes:

- MSI installers cannot be produced off-Windows (WiX is Windows-only); NSIS `.exe` installers are the cross-platform option.
- The installer and executable are unsigned, so Windows SmartScreen will warn on first run ("More info" → "Run anyway"). Proper distribution signing needs an EV/standard code-signing certificate and is easiest added later in CI.
- Installs per-user by default (no admin/UAC prompt).
- This route is documented by Tauri as experimental; if installer behavior ever looks wrong on real Windows hardware, the fallback is GitHub Actions with `tauri-apps/tauri-action` on `windows-latest`.

### Publishing a release (both platforms)

`./scripts/release.sh` builds the signed Windows NSIS installer and macOS
app/DMG, generates the `latest.json` update manifest, and creates (or updates,
with `--clobber`) the matching GitHub release at
`tbytez/teams-presence-manager`. To ship an update:

1. bump `version` in `src-tauri/tauri.conf.json` **and** `src-tauri/Cargo.toml`
2. commit and push
3. run `./scripts/release.sh`

Every running instance picks the update up within 4 hours. Requires the
minisign key above plus `gh` authenticated with `repo` scope.

### Code signing the Windows installer

Signing matters in corporate environments: unsigned apps hit SmartScreen warnings, Smart App Control blocks them outright, and AppLocker/WDAC publisher rules require signed binaries. Signing works on this Mac — no Windows needed:

```bash
brew install osslsigncode
```

With a code-signing certificate (PFX file) in hand, add to `bundle.windows` in `tauri.conf.json`:

```json
"sign_command": "osslsigncode sign -pkcs12 /path/to/cert.pfx -pass 'REDACTED' -n 'Teams Presence Manager' -i https://your-domain.example -t http://timestamp.digicert.com -in '%1' -out '%1.signed' && mv '%1.signed' '%1'"
```

Every `./scripts/package-windows.sh` run then signs both the application executable and the installer. Notes:

- EV certificates give instant SmartScreen reputation and pass Smart App Control; OV certificates satisfy corporate publisher rules but build SmartScreen reputation gradually.
- Keep the PFX password out of version control — reference it from an environment variable or a local-only config instead once this repository is under version control.
- The timestamp server keeps the signature valid after the certificate expires; do not omit it.

## Upstream safety review

Reviewed `osodevops/ms-teams-cli` at commit `a4fca2a3465b6d404898c5dcfccf2eae81ca87b4` (v0.14.0):

- MIT licensed, with attribution retained in `LICENSE-ms-teams-cli`.
- Network endpoints in the inspected source are Microsoft Entra ID and Microsoft Graph, plus user-supplied Teams/SharePoint resource URLs.
- Tokens are stored in OS secure storage or owner-only files; no upstream telemetry or token exfiltration path was apparent in the reviewed source.
- The repository has broad Teams messaging capabilities, but this app does not embed or invoke the CLI and does not request its messaging scopes.

This is a point-in-time source review, not a guarantee or a full supply-chain audit. Review the dependency lockfiles and use a custom Entra application for production/enterprise use.

## Attribution

Microsoft Graph authentication, token-storage, retry, and presence-session design patterns were adapted with reference to `osodevops/ms-teams-cli`. Its MIT license text is included in `LICENSE-ms-teams-cli`.
