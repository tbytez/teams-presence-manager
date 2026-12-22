#!/bin/bash
# Build signed installers for Windows + macOS and publish a GitHub release
# that the in-app updater consumes.
#
# Prerequisites:
#   - gh CLI authenticated (repo + workflow scopes)
#   - minisign key at ~/.tauri/teams-presence-manager.key and its password in the
#     Keychain (see signing-env.sh)
#   - the packaging toolchains from package-windows.sh / package-macos.sh
#
# Usage: ./scripts/release.sh [notes-file]
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="tbytez/teams-presence-manager"
VERSION=$(python3 -c "import json;print(json.load(open('src-tauri/tauri.conf.json'))['version'])")
TAG="v$VERSION"
# The tag must point at the source these artifacts are built from, which has to
# be committed and pushed (on any branch) for GitHub to accept it.
COMMIT=$(git rev-parse HEAD)
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "error: uncommitted changes"; exit 1; }
source scripts/signing-env.sh
echo "==> Building v$VERSION artifacts"

./scripts/package-windows.sh
./scripts/package-macos.sh

WIN_NSIS="src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis"
MAC_BUNDLE="src-tauri/target/release/bundle/macos"
DMG="src-tauri/target/release/bundle/dmg/Teams Presence Manager_${VERSION}_aarch64.dmg"
STAGING=$(mktemp -d)
trap 'rm -rf "$STAGING"' EXIT

echo "==> Staging release assets"
# Spaces become dots in asset names so download URLs need no escaping.
WIN_EXE="$WIN_NSIS/Teams Presence Manager_${VERSION}_x64-setup.exe"
[ -f "$WIN_EXE" ] || { echo "error: $WIN_EXE not found"; exit 1; }
cp "$WIN_EXE" "$STAGING/Teams.Presence.Manager_${VERSION}_x64-setup.exe"
cp "$WIN_EXE.sig" "$STAGING/Teams.Presence.Manager_${VERSION}_x64-setup.exe.sig" 2>/dev/null \
  || { echo "error: missing Windows updater signature. Is TAURI_SIGNING_PRIVATE_KEY set?"; exit 1; }

MAC_TAR=$(ls "$MAC_BUNDLE"/*.app.tar.gz 2>/dev/null | head -1 || true)
if [ -n "$MAC_TAR" ]; then
  cp "$MAC_TAR" "$STAGING/Teams.Presence.Manager_${VERSION}_aarch64.app.tar.gz"
  cp "$MAC_TAR.sig" "$STAGING/Teams.Presence.Manager_${VERSION}_aarch64.app.tar.gz.sig"
fi
[ -f "$DMG" ] && cp "$DMG" "$STAGING/Teams.Presence.Manager_${VERSION}_aarch64.dmg"

# Portable exe: same binary the installer carries, runnable without installing.
PORTABLE="src-tauri/target/x86_64-pc-windows-msvc/release/teams-presence-manager.exe"
PORTABLE_ASSET="$STAGING/Teams.Presence.Manager_${VERSION}_x64-portable.exe"
cp "$PORTABLE" "$PORTABLE_ASSET"
# Portable copies update by swapping this file in, so it needs a signature too.
# The password comes from the environment, see signing-env.sh.
npx tauri signer sign -f "$SIGNING_KEY" "$PORTABLE_ASSET" >/dev/null

echo "==> Generating latest.json"
python3 - "$STAGING" "$VERSION" "$REPO" "$TAG" <<'PYEOF'
import json, sys, os, datetime
staging, version, repo, tag = sys.argv[1:5]
base = f"https://github.com/{repo}/releases/download/{tag}"
platforms = {}

def entry(asset_prefix, suffix):
    sig_path = os.path.join(staging, asset_prefix + suffix + ".sig")
    asset = asset_prefix + suffix
    if not os.path.exists(sig_path):
        return None
    signature = open(sig_path).read().strip()
    return {"signature": signature, "url": f"{base}/{asset}"}

prefix = f"Teams.Presence.Manager_{version}"
win = entry(prefix, "_x64-setup.exe")
if win:
    platforms["windows-x86_64"] = win
portable = entry(prefix, "_x64-portable.exe")
if portable:
    platforms["windows-x86_64-portable"] = portable
mac = entry(prefix, "_aarch64.app.tar.gz")
if mac:
    platforms["darwin-aarch64"] = mac

if not platforms:
    print("error: no signed updater artifacts found", file=sys.stderr)
    sys.exit(1)

manifest = {
    "version": version,
    "notes": f"Teams Presence Manager {tag}. See the release notes on GitHub.",
    "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "platforms": platforms,
}
out = os.path.join(staging, "latest.json")
with open(out, "w") as f:
    json.dump(manifest, f, indent=2)
print("latest.json platforms:", ", ".join(platforms))
PYEOF

echo "==> Publishing $TAG to $REPO"
if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release upload "$TAG" --repo "$REPO" --clobber "$STAGING"/*
else
  NOTES_FLAG=(--generate-notes)
  [ -n "${1:-}" ] && [ -f "${1:-}" ] && NOTES_FLAG=(--notes-file "$1")
  gh release create "$TAG" --repo "$REPO" --target "$COMMIT" --title "Teams Presence Manager $TAG" "${NOTES_FLAG[@]}" "$STAGING"/*
fi
echo "==> Released: https://github.com/$REPO/releases/tag/$TAG"
