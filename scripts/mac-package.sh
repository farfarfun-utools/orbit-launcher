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

WORK_TMP="$(mktemp -d -t orbit-sign)"
KEYCHAIN_PATH="${WORK_TMP}/orbit-build.keychain-db"
KEYCHAIN_PASS="$(openssl rand -hex 16)"
ORIG_KEYCHAINS=()

cleanup() {
  if [[ -f "$KEYCHAIN_PATH" ]]; then
    security delete-keychain "$KEYCHAIN_PATH" >/dev/null 2>&1 || true
    if [[ ${#ORIG_KEYCHAINS[@]} -gt 0 ]]; then
      security list-keychains -d user -s "${ORIG_KEYCHAINS[@]}" >/dev/null 2>&1 || true
    fi
  fi
  rm -rf "$WORK_TMP"
}
trap cleanup EXIT

HAS_NOTARY=false
if [[ -n "${APPLE_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  HAS_NOTARY=true
fi

CERT_SHA1=""
CERT_SUBJECT=""
IS_APPLE_DEVELOPER_ID=false

if [[ -n "${CSC_LINK:-}" && -n "${CSC_KEY_PASSWORD:-}" ]]; then
  echo "==> Importing code-signing certificate into temporary keychain"
  P12_FILE="${WORK_TMP}/cert.p12"
  CRT_FILE="${WORK_TMP}/cert.pem"

  # Decode base64 CSC_LINK (strip whitespace/newlines)
  printf '%s' "$CSC_LINK" | tr -d '[:space:]' | base64 --decode > "$P12_FILE"

  # Extract certificate subject and SHA-1 fingerprint (try standard first, fallback to -legacy)
  if ! openssl pkcs12 -in "$P12_FILE" -clcerts -nokeys -passin "pass:${CSC_KEY_PASSWORD}" -out "$CRT_FILE" 2>/dev/null; then
    openssl pkcs12 -legacy -in "$P12_FILE" -clcerts -nokeys -passin "pass:${CSC_KEY_PASSWORD}" -out "$CRT_FILE"
  fi
  CERT_SUBJECT="$(openssl x509 -in "$CRT_FILE" -noout -subject)"
  CERT_SHA1="$(openssl x509 -in "$CRT_FILE" -noout -fingerprint -sha1 | sed 's/^.*=//; s/://g')"
  echo "Certificate: $CERT_SUBJECT (SHA-1: $CERT_SHA1)"

  if [[ "$CERT_SUBJECT" == *"Developer ID Application"* ]]; then
    IS_APPLE_DEVELOPER_ID=true
  fi

  # Preserve existing user keychains and create isolated build keychain
  while IFS= read -r line; do
    kc="$(echo "$line" | sed 's/^[[:space:]]*"//; s/"[[:space:]]*$//')"
    [[ -n "$kc" ]] && ORIG_KEYCHAINS+=("$kc")
  done < <(security list-keychains -d user)

  security create-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH"
  security set-keychain-settings -lut 21600 "$KEYCHAIN_PATH"
  security unlock-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH"
  security import "$P12_FILE" \
    -k "$KEYCHAIN_PATH" \
    -P "$CSC_KEY_PASSWORD" \
    -T /usr/bin/codesign \
    -T /usr/bin/security \
    -A
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASS" "$KEYCHAIN_PATH" >/dev/null
  security list-keychains -d user -s "$KEYCHAIN_PATH" "${ORIG_KEYCHAINS[@]}"
  security find-identity -p codesigning "$KEYCHAIN_PATH" || true
fi

if [[ "${REQUIRE_MAC_NOTARIZATION:-false}" == "true" ]]; then
  if [[ "$IS_APPLE_DEVELOPER_ID" != "true" || "$HAS_NOTARY" != "true" ]]; then
    echo "ERROR: REQUIRE_MAC_NOTARIZATION=true requires an official Developer ID Application certificate and Apple notarization credentials." >&2
    exit 1
  fi
fi

sign_bundle_inside_out() {
  local app="$1"
  local identity="$2"
  local mode="$3" # "apple" | "dev" | "adhoc"
  local common_flags=(--force --sign "$identity")
  if [[ "$mode" != "adhoc" && -f "$KEYCHAIN_PATH" ]]; then
    common_flags+=(--keychain "$KEYCHAIN_PATH")
  fi
  if [[ "$mode" == "apple" ]]; then
    common_flags+=(--options runtime --timestamp)
  else
    common_flags+=(--timestamp=none)
  fi

  # 1. Sign nested native libraries (.dylib, .so, .node)
  while IFS= read -r -d '' bin; do
    codesign "${common_flags[@]}" "$bin"
  done < <(find "$app/Contents" -type f \( -name "*.dylib" -o -name "*.so" -o -name "*.node" \) -print0)

  # 2. Sign nested helper executables inside frameworks (e.g. chrome_crashpad_handler, ShipIt)
  if [[ -d "$app/Contents/Frameworks" ]]; then
    while IFS= read -r -d '' helper_bin; do
      codesign "${common_flags[@]}" "$helper_bin"
    done < <(find "$app/Contents/Frameworks" -type f -perm +111 ! -name "*.dylib" ! -name "*.so" ! -name "*.node" \( -path "*/Helpers/*" -o -name "ShipIt" \) -print0)

    # 3. Sign nested .framework bundles
    while IFS= read -r -d '' fw; do
      codesign "${common_flags[@]}" "$fw"
    done < <(find "$app/Contents/Frameworks" -maxdepth 1 -type d -name "*.framework" -print0)

    # 4. Sign nested .app helpers
    while IFS= read -r -d '' nested_app; do
      codesign "${common_flags[@]}" --entitlements "$ENTITLEMENTS" "$nested_app"
    done < <(find "$app/Contents/Frameworks" -maxdepth 1 -type d -name "*.app" -print0)
  fi

  # 5. Sign main app bundle last
  codesign "${common_flags[@]}" --entitlements "$ENTITLEMENTS" "$app"
}

echo "==> Step 1: Build Orbit.app (${ARCH})"
rm -rf "release/${APP_DIR_NAME}" "$DMG_PATH"
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir "--${ARCH}" --config electron-builder.yml -c.mac.identity=null --publish never

echo "==> Step 2: Sign all nested code and Orbit.app"
if [[ "$IS_APPLE_DEVELOPER_ID" == "true" ]]; then
  sign_bundle_inside_out "$APP_PATH" "$CERT_SHA1" "apple"
elif [[ -n "$CERT_SHA1" ]]; then
  echo "Using persistent development code-signing certificate (${CERT_SHA1})"
  sign_bundle_inside_out "$APP_PATH" "$CERT_SHA1" "dev"
else
  echo "::warning::No signing certificate configured; falling back to ad-hoc bundle signing."
  sign_bundle_inside_out "$APP_PATH" "-" "adhoc"
fi

echo "==> Step 3: Verify Orbit.app signature"
codesign --verify --deep --strict --verbose=2 "$APP_PATH"
codesign -dvv "$APP_PATH"

if [[ "$IS_APPLE_DEVELOPER_ID" == "true" ]]; then
  if [[ "$HAS_NOTARY" != "true" ]]; then
    echo "ERROR: Developer ID Application certificate is configured, but APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID are missing." >&2
    exit 1
  fi
  echo "==> Step 4: Notarize & staple Orbit.app"
  APP_ZIP="${WORK_TMP}/Orbit.zip"
  ditto -c -k --sequesterRsrc --keepParent "$APP_PATH" "$APP_ZIP"

  xcrun notarytool submit "$APP_ZIP" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait

  xcrun stapler staple "$APP_PATH"
  xcrun stapler validate "$APP_PATH"
  spctl --assess --type execute --verbose=4 "$APP_PATH"
fi

echo "==> Step 5: Create DMG from finalized Orbit.app (without modifying .app)"
DMG_STAGE="${WORK_TMP}/dmg-stage"
mkdir -p "$DMG_STAGE"
cp -R "$APP_PATH" "$DMG_STAGE/Orbit.app"
ln -s /Applications "$DMG_STAGE/Applications"

hdiutil create \
  -volname "Orbit ${VERSION}" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

echo "==> Step 6: Sign and verify DMG"
if [[ "$IS_APPLE_DEVELOPER_ID" == "true" ]]; then
  codesign --force --keychain "$KEYCHAIN_PATH" --sign "$CERT_SHA1" --timestamp "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"

  xcrun notarytool submit "$DMG_PATH" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait

  xcrun stapler staple "$DMG_PATH"
  xcrun stapler validate "$DMG_PATH"
elif [[ -n "$CERT_SHA1" ]]; then
  codesign --force --keychain "$KEYCHAIN_PATH" --sign "$CERT_SHA1" --timestamp=none "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"
fi

echo "==> Done: $DMG_PATH"
ls -lh "$DMG_PATH"
