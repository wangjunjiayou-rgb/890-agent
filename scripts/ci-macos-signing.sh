#!/bin/bash
# For a fresh GitHub-hosted Mac only. Never install signing keys on a shared runner.
set -euo pipefail
set +x
umask 077
[[ "$RUNNER_OS" == macOS && "$RUNNER_ENVIRONMENT" == github-hosted ]]
[[ "$GITHUB_REPOSITORY" == wangjunjiayou-rgb/890-agent && "$GITHUB_REF" == refs/heads/build/signed-mac/* ]]
[[ "$APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]
work=$(mktemp -d "$RUNNER_TEMP/890-sign.XXXXXXXX")
export APPLE_KEYCHAIN="$work/signing.keychain-db"
export APPLE_KEYCHAIN_PROFILE="890-notary"
cleanup() {
  security delete-keychain "$APPLE_KEYCHAIN" >/dev/null 2>&1 || true
  rm -f "$work/identity.p12" "$work/probe"
  rmdir "$work" 2>/dev/null || true
}
trap cleanup EXIT
pass=$(openssl rand -hex 32)
security create-keychain -p "$pass" "$APPLE_KEYCHAIN"
security set-keychain-settings -lut 10800 "$APPLE_KEYCHAIN"
security unlock-keychain -p "$pass" "$APPLE_KEYCHAIN"
security list-keychains -d user -s "$APPLE_KEYCHAIN" "$HOME/Library/Keychains/login.keychain-db"
printf '%s' "$MAC_CERTIFICATE_P12" | /usr/bin/base64 -D > "$work/identity.p12"
security import "$work/identity.p12" -k "$APPLE_KEYCHAIN" -P "$MAC_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
rm -f "$work/identity.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$APPLE_KEYCHAIN" >/dev/null
unset MAC_CERTIFICATE_P12 MAC_CERTIFICATE_PASSWORD pass
identity=$(security find-identity -v -p codesigning "$APPLE_KEYCHAIN" | awk -v team="($APPLE_TEAM_ID)" '/Developer ID Application:/ && index($0, team) {print $2}')
[[ "$identity" =~ ^[A-F0-9a-f]{40}$ ]] || { echo "Missing or ambiguous Developer ID Application"; exit 1; }
if [[ "$1" == verify ]]; then
  printf 'int main(void){return 0;}\n' | xcrun clang -x c - -o "$work/probe"
  codesign --force --timestamp --options runtime --sign "$identity" "$work/probe"
  codesign --verify --strict "$work/probe"
  codesign -dv --verbose=4 "$work/probe" 2>&1 | grep -Fqx "TeamIdentifier=$APPLE_TEAM_ID"
  echo "Developer ID signing and timestamp verified on $(uname -m)"
fi
if ! xcrun notarytool store-credentials "$APPLE_KEYCHAIN_PROFILE" --keychain "$APPLE_KEYCHAIN" \
  --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" >/dev/null 2>&1; then
  echo "Apple notarization credential validation failed"
  exit 1
fi
unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD
if [[ "$1" == verify ]]; then
  xcrun notarytool history --keychain "$APPLE_KEYCHAIN" --keychain-profile "$APPLE_KEYCHAIN_PROFILE" --output-format json >/dev/null
  echo "Apple notarization authentication verified"
elif [[ "$1" == build ]]; then
  node scripts/build-macos-beta.mjs "$VERSION" "$ARCH" "$RUNNER_TEMP/output"
else
  exit 2
fi
