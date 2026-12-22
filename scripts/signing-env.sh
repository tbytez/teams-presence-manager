# Sourced by the packaging and release scripts. Loads the update-signing key's
# password from the macOS Keychain, unless the environment already provides it.
#
# One-time setup on a new Mac (each command asks for the password):
#   npx tauri signer generate -w ~/.tauri/teams-presence-manager.key
#   security add-generic-password -a "$USER" -s teams-presence-manager-signing -w
# To move an existing key, copy the key file and run only the second command.
SIGNING_KEY="$HOME/.tauri/teams-presence-manager.key"
if [ -f "$SIGNING_KEY" ] && [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ]; then
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$(security find-generic-password \
    -a "$USER" -s teams-presence-manager-signing -w) \
    || { echo "error: signing key password not found in the Keychain, see scripts/signing-env.sh" >&2; exit 1; }
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD
fi
