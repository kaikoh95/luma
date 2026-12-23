#!/bin/bash
# The app's own Hub and PressPrompt with Tests/PressHost.swift, for a press in a test (Contract 3F).
# The flags are those of test.sh.
set -euo pipefail
[[ $# == 1 ]] || { echo 'usage: press-host.sh <output file>' >&2; exit 2; }
output="$1"
[[ $output == /* ]] || output="$PWD/$output"
cd "$(dirname "$0")"
xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -parse-as-library \
    Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/PressPrompt.swift Tests/PressHost.swift -o "$output"
