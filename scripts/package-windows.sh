#!/bin/bash
# Cross-compile the Windows NSIS installer from macOS.
#
# One-time toolchain setup:
#   brew install rustup llvm lld makensis
#   rustup target add x86_64-pc-windows-msvc
#   mkdir -p ~/.cargo/bin
#   ln -sf "$(brew --prefix rustup)/libexec/bin/rustup" ~/.cargo/bin/cargo
#   ln -sf "$(brew --prefix rustup)/libexec/bin/rustup" ~/.cargo/bin/rustc
#   download the universal2 cargo-xwin binary from
#   https://github.com/rust-cross/cargo-xwin/releases/latest into a PATH dir
#
# cargo-xwin downloads the MSVC CRT/SDK into the xwin cache on first use.
# NSIS installers are the only Windows bundle that can be produced off-Windows
# (MSI requires WiX, which is Windows-only).
set -euo pipefail
cd "$(dirname "$0")/.."

# rustup shims first so cargo/rustc resolve to the rustup toolchain (which owns
# the windows-msvc target), not brew's standalone rust. lld/llvm are keg-only.
for llvm in /opt/homebrew/opt/llvm@22 /opt/homebrew/opt/llvm; do
  [ -d "$llvm/bin" ] && export PATH="$llvm/bin:$PATH"
done
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/lld/bin:$PATH"

# Update signing: signs the updater artifacts (.sig) with the minisign key so
# the in-app updater can cryptographically verify downloads. Generate once with:
#   npx tauri signer generate -w ~/.tauri/teams-presence-manager.key --ci -p ""
if [ -f "$HOME/.tauri/teams-presence-manager.key" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/teams-presence-manager.key"
fi

npm run tauri build -- --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis "$@"
