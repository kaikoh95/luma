#!/bin/bash
# PressPromptTests, HubTests and AdapterTests by the lines of test.sh, and a type check of the app
# and of the press host. It builds no app and starts no installed one.
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/luma-press-tests.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
compiler=(xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -parse-as-library)
"${compiler[@]}" -typecheck -D LUMA_VIRTUAL_DISPLAY -import-objc-header VirtualMonitor.h Launcher/*.swift
"${compiler[@]}" -typecheck Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/PressPrompt.swift Tests/PressHost.swift
"${compiler[@]}" Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/PressPrompt.swift Tests/PressPromptTests.swift -o "$tmp/press-prompt-tests"
"$tmp/press-prompt-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Launcher/Dashboard.swift Launcher/TimerBridge.swift Tests/HubTests.swift Tests/WebSmoke.swift -o "$tmp/hub-tests"
"$tmp/hub-tests" --press
"${compiler[@]}" Action/Catalog.swift Action/Request.swift Action/Window.swift Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Tests/AdapterTests.swift -o "$tmp/adapter-tests"
"$tmp/adapter-tests"
