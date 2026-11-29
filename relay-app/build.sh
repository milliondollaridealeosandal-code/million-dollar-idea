#!/bin/bash
# Builds dist/Relay.app with the Apple command line tools (no Xcode project needed).
set -euo pipefail
cd "$(dirname "$0")"
APP="dist/Relay.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -swift-version 5 -target arm64-apple-macos13.0 \
  -framework AppKit -framework WebKit \
  Sources/*.swift -o "$APP/Contents/MacOS/Relay"
cp Info.plist "$APP/Contents/Info.plist"
cp -R web "$APP/Contents/Resources/web"
[ -f assets/Relay.icns ] && cp assets/Relay.icns "$APP/Contents/Resources/Relay.icns"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
echo "Built $APP"
