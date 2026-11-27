#!/bin/bash
# Builds native/pulse_glass.node (macOS only; needs Xcode 26+ command line tools).
# Node-API is ABI-stable, so Node's headers work for Electron too.
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "Native glass is macOS only; skipped."; exit 0; }
cd "$(dirname "$0")/.."
include="$(node -p "require('path').resolve(process.execPath, '../../include/node')")"
xcrun clang++ -std=c++20 -fobjc-arc -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 -DNAPI_VERSION=8 \
  -I"$include" -bundle -undefined dynamic_lookup -framework Cocoa -framework QuartzCore \
  native/pulse_glass.mm -o native/pulse_glass.node
codesign -f -s - native/pulse_glass.node
echo "Built native/pulse_glass.node"
