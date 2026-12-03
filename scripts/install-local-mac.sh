#!/usr/bin/env bash
# Builds Pulse Edit for this Mac and installs it as /Applications/Pulse Edit.app,
# signed with a STABLE local identity so macOS keeps folder access (Desktop,
# Downloads) across rebuilds. Ad-hoc signing ("-") changes the code identity on
# every build, and macOS then asks for each folder again.
#
#   bash scripts/install-local-mac.sh            # build into dist/, then install
#   bash scripts/install-local-mac.sh --no-install
#
# Identity: $PULSE_SIGN_IDENTITY (name or SHA-1), else the first valid
# "Apple Development" identity, else "Pulse Edit Local Signing" (self-signed,
# see docs/build-local-mac.md). Runtimes must already be staged
# (bash scripts/prepare-resources.sh arm64). userData is never touched.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
INSTALL=1
[ "${1:-}" = "--no-install" ] && INSTALL=0
ARCH="$(uname -m)"; [ "$ARCH" = "x86_64" ] && ARCH=x64
ENTITLEMENTS="$ROOT/build/entitlements.local.mac.plist"
TARGET="/Applications/Pulse Edit.app"

identity="${PULSE_SIGN_IDENTITY:-}"
if [ -z "$identity" ]; then
  identity="$(security find-identity -v -p codesigning | awk '/"Apple Development: /{print $2; exit}')"
fi
if [ -z "$identity" ]; then
  identity="$(security find-identity -v -p codesigning | awk '/"Pulse Edit Local Signing"/{print $2; exit}')"
fi
if [ -z "$identity" ]; then
  echo "No stable signing identity found. Create one as described in docs/build-local-mac.md." >&2
  exit 1
fi
echo "Signing with $(security find-identity -v -p codesigning | grep "$identity" | sed 's/^ *[0-9]*) //')"

npx electron-vite build
# electron-builder signs inside-out (helpers, frameworks, bundled binaries) with this identity.
# No secure timestamp: a local build needs none, and timestamping each of the
# thousands of bundled Python files on Apple's server takes many minutes.
npx electron-builder --mac "--$ARCH" --dir \
  -c.mac.identity="$identity" \
  -c.mac.entitlements="$ENTITLEMENTS" \
  -c.mac.entitlementsInherit="$ENTITLEMENTS" \
  -c.mac.notarize=false \
  -c.mac.timestamp=none \
  -c.mac.extendInfo.CFBundleDisplayName="Pulse Edit"

built="$(ls -d dist/mac*/Pulse\ Edit.app | head -1)"
codesign --verify --deep --strict "$built"
echo "Designated requirement:"
codesign -d -r- "$built" 2>&1 | grep designated

[ "$INSTALL" = 1 ] || { echo "Built $built"; exit 0; }

# Quit the running copy, keep the old app until the new one has launched.
osascript -e 'tell application id "com.bridgemind.bridgeclip" to quit' 2>/dev/null || true
for _ in $(seq 1 20); do pgrep -f "$TARGET/Contents/MacOS/" >/dev/null || break; sleep 0.5; done
backup=""
if [ -d "$TARGET" ]; then
  backup="$(mktemp -d)/Pulse Edit.app"
  ditto "$TARGET" "$backup"
  rm -rf "$TARGET"
fi
ditto "$built" "$TARGET"
open "$TARGET"
sleep 6
if pgrep -f "$TARGET/Contents/MacOS/" >/dev/null; then
  echo "Installed and running: $TARGET"
  [ -n "$backup" ] && rm -rf "$(dirname "$backup")"
else
  echo "The new app did not stay open. The previous app is at: $backup" >&2
  exit 1
fi
