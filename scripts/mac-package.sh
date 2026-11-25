#!/usr/bin/env bash
set -euo pipefail

ARCH="${1:-arm64}"
if [[ "$ARCH" != "arm64" && "$ARCH" != "x64" ]]; then
  echo "Usage: bash scripts/mac-package.sh <arm64|x64>" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
APP_DIR_NAME=$([ "$ARCH" = "arm64" ] && echo "mac-arm64" || echo "mac")
APP_PATH="release/${APP_DIR_NAME}/Orbit.app"
DMG_PATH="release/Orbit-v${VERSION}-macos-${ARCH}.dmg"
ENTITLEMENTS="build/entitlements.mac.plist"

HAS_CERT=false
if [[ -n "${CSC_LINK:-}" && -n "${CSC_KEY_PASSWORD:-}" ]]; then
  HAS_CERT=true
elif security find-identity -v -p codesigning 2>/dev/null | grep -q "Developer ID Application"; then
  HAS_CERT=true
fi

HAS_NOTARY=false
if [[ -n "${APPLE_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  HAS_NOTARY=true
fi

if [[ "${REQUIRE_MAC_NOTARIZATION:-false}" == "true" ]]; then
  if [[ "$HAS_CERT" != "true" || "$HAS_NOTARY" != "true" ]]; then
    echo "ERROR: REQUIRE_MAC_NOTARIZATION=true requires CSC_LINK, CSC_KEY_PASSWORD, APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, and APPLE_TEAM_ID." >&2
    exit 1
  fi
fi

echo "==> Step 1: Build Orbit.app (${ARCH})"
rm -rf "release/${APP_DIR_NAME}" "$DMG_PATH"

if [[ "$HAS_CERT" == "true" ]]; then
  # Full Developer ID signing via electron-builder (nested Frameworks, Helpers, and Orbit.app)
  npx electron-builder --mac dir "--${ARCH}" --config electron-builder.yml -c.forceCodeSigning=true --publish never

  echo "==> Confirming codesigning identities in keychain"
  security find-identity -v -p codesigning

  SIGN_IDENTITY="$(codesign -dvv "$APP_PATH" 2>&1 | awk -F= '/^Authority=Developer ID Application/{print $2; exit}')"
  if [[ -z "$SIGN_IDENTITY" ]]; then
    echo "ERROR: Orbit.app is not signed with a Developer ID Application certificate." >&2
    codesign -dvv "$APP_PATH" 2>&1 || true
    exit 1
  fi
  echo "Signed with: $SIGN_IDENTITY"
else
  echo "::warning::Apple Developer ID credentials (CSC_LINK / CSC_KEY_PASSWORD) not configured. Performing full deep ad-hoc bundle signing so Contents/_CodeSignature is valid, but Gatekeeper notarization requires Apple Developer secrets."
  CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir "--${ARCH}" --config electron-builder.yml -c.mac.identity=null --publish never

  # Ensure complete bundle signature (Contents/_CodeSignature + all nested helpers/frameworks) so codesign --verify passes cleanly
  echo "==> Applying complete deep ad-hoc signature to Orbit.app"
  codesign --force --deep --sign - --entitlements "$ENTITLEMENTS" "$APP_PATH"
fi

echo "==> Step 2: Verify Orbit.app signature"
codesign --verify --deep --strict --verbose=2 "$APP_PATH"
codesign -dvv "$APP_PATH"

if [[ "$HAS_CERT" == "true" && "$HAS_NOTARY" == "true" ]]; then
  echo "==> Step 3: Notarize & staple Orbit.app"
  APP_ZIP="$(mktemp -t orbit-app).zip"
  trap 'rm -f "$APP_ZIP"' EXIT
  ditto -c -k --sequesterRsrc --keepParent "$APP_PATH" "$APP_ZIP"

  xcrun notarytool submit "$APP_ZIP" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait

  xcrun stapler staple "$APP_PATH"
  xcrun stapler validate "$APP_PATH"
  spctl --assess --type execute --verbose=4 "$APP_PATH"
elif [[ "$HAS_CERT" == "true" ]]; then
  echo "ERROR: Developer ID certificate is present but Apple notarization credentials (APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID) are missing." >&2
  exit 1
fi

echo "==> Step 4: Create DMG from finalized Orbit.app (without modifying .app)"
DMG_STAGE="$(mktemp -d -t orbit-dmg)"
cp -R "$APP_PATH" "$DMG_STAGE/Orbit.app"
ln -s /Applications "$DMG_STAGE/Applications"

hdiutil create \
  -volname "Orbit ${VERSION}" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH"
rm -rf "$DMG_STAGE"

if [[ "$HAS_CERT" == "true" && "$HAS_NOTARY" == "true" ]]; then
  echo "==> Step 5: Sign, notarize, staple, and validate DMG"
  codesign --force --sign "$SIGN_IDENTITY" --timestamp "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"

  xcrun notarytool submit "$DMG_PATH" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait

  xcrun stapler staple "$DMG_PATH"
  xcrun stapler validate "$DMG_PATH"
fi

echo "==> Done: $DMG_PATH"
ls -lh "$DMG_PATH"
