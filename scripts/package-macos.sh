#!/bin/bash
# Build the macOS .app and wrap it in a distributable DMG.
# The DMG is assembled with plain hdiutil instead of Tauri's AppleScript layout
# step, which needs Finder automation permission most terminals do not have.
set -euo pipefail
cd "$(dirname "$0")/.."

# Sign updater artifacts (.app.tar.gz.sig) with the minisign key, see
# signing-env.sh for key setup.
source scripts/signing-env.sh
if [ -f "$SIGNING_KEY" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$SIGNING_KEY"
fi

npm run tauri build -- --bundles app

APP_PATH="src-tauri/target/release/bundle/macos/Teams Presence Manager.app"
VERSION=$(python3 -c "import json;print(json.load(open('src-tauri/tauri.conf.json'))['version'])")
DMG_DIR="src-tauri/target/release/bundle/dmg"
DMG_PATH="$DMG_DIR/Teams Presence Manager_${VERSION}_aarch64.dmg"

mkdir -p "$DMG_DIR"
STAGING=$(mktemp -d)
trap 'rm -rf "$STAGING"' EXIT
cp -R "$APP_PATH" "$STAGING/"
ln -s /Applications "$STAGING/Applications"
rm -f "$DMG_PATH"
hdiutil create -volname "Teams Presence Manager" -srcfolder "$STAGING" -ov -format UDZO "$DMG_PATH" 2>/dev/null | tail -1
echo "DMG: $DMG_PATH"
