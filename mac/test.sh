#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -x bin/luma-action || ! -x bin/Luma.app/Contents/MacOS/Luma ]]; then ./build.sh; fi
tmp="$(mktemp -d "$PWD/bin/LumaTests.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
compiler=(xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -parse-as-library)
if [[ ${1:-} != --desktop ]]; then
"${compiler[@]}" Action/Catalog.swift Action/Request.swift Action/Window.swift Launcher/Hub.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Tests/AdapterTests.swift -o "$tmp/adapter-tests"
"$tmp/adapter-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Tests/MediaTests.swift -o "$tmp/media-tests"
"$tmp/media-tests"
node Tests/check.mjs
fi
"${compiler[@]}" Launcher/Desktop.swift Tests/DesktopTests.swift -o "$tmp/desktop-tests"
"$tmp/desktop-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/Navigation.swift Tests/NavigationTests.swift -o "$tmp/navigation-tests"
"$tmp/navigation-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/Navigation.swift Launcher/TimerBridge.swift Launcher/Permissions.swift Tests/PermissionsTests.swift -o "$tmp/permission-tests"
"$tmp/permission-tests"
codesign --verify --deep --strict bin/Luma.app
if [[ ${1:-} == --hub || ${1:-} == --web ]]; then
    "${compiler[@]}" Launcher/Hub.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Launcher/Dashboard.swift Launcher/TimerBridge.swift Tests/HubTests.swift Tests/WebSmoke.swift -o "$tmp/hub-tests"
    LUMA_HOME="$tmp/test-home" "$tmp/hub-tests" "$1"
fi
