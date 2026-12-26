#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
test_app_is_current() {
    local app=bin/Luma.app/Contents resource=bin/Luma.app/Contents/Resources
    local src key expected sdk
    [[ -x "$app/MacOS/Luma" && -x bin/luma-action && -x bin/luma-credentials ]] || return 1
    for src in build.sh signing.py VirtualMonitor.m VirtualMonitor.h Launcher Launcher/Info.plist Launcher/Luma.entitlements Launcher/*.swift Peer/peer.c Launcher/Node.entitlements; do
        [[ ! "$src" -nt "$app/MacOS/Luma" ]] || return 1
    done
    for src in Action Action/*.swift Launcher/ShareDisplay.swift; do
        [[ ! "$src" -nt bin/luma-action ]] || return 1
    done
    [[ ! ProviderKey.swift -nt bin/luma-credentials ]] || return 1
    if [[ -f ../hub/Intelligence.swift ]]; then
        sdk=$(xcrun --sdk macosx --show-sdk-path) || return 1
        if [[ -d "$sdk/System/Library/Frameworks/FoundationModels.framework" ]]; then
            [[ -x bin/luma-transcribe && ! Transcribe.swift -nt bin/luma-transcribe && ! Launcher/NoteTranscriber.swift -nt bin/luma-transcribe ]] || return 1
            [[ -x bin/luma-intelligence && ! ../hub/Intelligence.swift -nt bin/luma-intelligence ]] || return 1
        fi
    fi
    # An app copied from an archive can be newer than the checked-out sources.
    [[ -f "$app/Info.plist" ]] || return 1
    for key in CFBundleShortVersionString CFBundleVersion; do
        expected=$(plutil -extract "$key" raw -o - Launcher/Info.plist) || return 1
        [[ "$expected" == "$(plutil -extract "$key" raw -o - "$app/Info.plist")" ]] || return 1
    done
    if [[ -e ../web/luma.icns || -e "$resource/luma.icns" ]]; then
        cmp -s ../web/luma.icns "$resource/luma.icns" || return 1
    fi
    # Development apps load hub and web directly from the checkout. A bundled
    # app carries a frozen copy, so check its inputs before reusing it.
    if [[ -x "$resource/node" ]]; then
        [[ ! ../package.json -nt "$app/MacOS/Luma" && ! ../package-lock.json -nt "$app/MacOS/Luma" ]] || return 1
        for src in ../hub/*.js ../web/*.js ../web/*.css ../web/*.html ../web/favicon.png ../web/orb.png \
            ../web/inter.woff2 ../web/inter-LICENSE.txt ../web/lucide-LICENSE.txt; do
            cmp -s "$src" "$resource/${src#../}" || return 1
        done
        for src in "$resource"/hub/*.js "$resource"/web/*.js "$resource"/web/*.css "$resource"/web/*.html; do
            [[ -f "../${src#"$resource"/}" ]] || return 1
        done
    else
        [[ -s "$resource/node-path" && -x "$(<"$resource/node-path")" ]] || return 1
    fi
}
/usr/bin/python3 -B Tests/SigningTests.py
if ! test_app_is_current; then ./build.sh; fi
tmp="$(mktemp -d "$PWD/bin/LumaTests.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
compiler=(xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -parse-as-library)
"${compiler[@]}" Action/Catalog.swift Action/Request.swift Action/Assist.swift Action/Screens.swift Action/AssistButton.swift Action/Unlock.swift Launcher/ShareDisplay.swift Tests/AssistButtonTests.swift -o "$tmp/assist-button-tests"
"$tmp/assist-button-tests"
"${compiler[@]}" Action/Screens.swift Tests/ScreensTests.swift -o "$tmp/screens-tests"; "$tmp/screens-tests"
"${compiler[@]}" Action/Unlock.swift Launcher/ShareDisplay.swift Tests/UnlockTests.swift -o "$tmp/unlock-tests"
"$tmp/unlock-tests"
if [[ -f VirtualMonitor.m ]]; then
    xcrun clang -target "$(uname -m)-apple-macos14.0" -fobjc-arc -c VirtualMonitor.m -o "$tmp/VirtualMonitor.o"
    "${compiler[@]}" -D LUMA_VIRTUAL_DISPLAY -import-objc-header VirtualMonitor.h Launcher/VirtualMonitor.swift \
        Tests/VirtualMonitorTests.swift "$tmp/VirtualMonitor.o" -o "$tmp/virtual-monitor-tests"
    "$tmp/virtual-monitor-tests"
fi
"${compiler[@]}" Launcher/LinkKey.swift Tests/LinkKeyTests.swift -o "$tmp/link-key-tests"; "$tmp/link-key-tests"
if [[ ${1:-} != --desktop ]]; then
"${compiler[@]}" Action/Catalog.swift Action/Request.swift Action/Window.swift Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Tests/AdapterTests.swift -o "$tmp/adapter-tests"
"$tmp/adapter-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Tests/MediaTests.swift -o "$tmp/media-tests"
"$tmp/media-tests"
node Tests/check.mjs
node --no-maglev-osr --test Tests/self-update.mjs
fi
"${compiler[@]}" Launcher/Desktop.swift Tests/DesktopTests.swift -o "$tmp/desktop-tests"
"$tmp/desktop-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/AgentActivity.swift Tests/AgentActivityTests.swift -o "$tmp/activity-tests"
"$tmp/activity-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/Navigation.swift Launcher/VoiceCall.swift Launcher/AgentWindow.swift Launcher/Desktop.swift Launcher/AssistIndicator.swift Launcher/ShareDisplay.swift Launcher/SharingDisplayPower.swift Launcher/LocalAppTask.swift Tests/NavigationTests.swift -o "$tmp/navigation-tests"
"$tmp/navigation-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/Navigation.swift Launcher/AssistIndicator.swift Launcher/ShareDisplay.swift Launcher/SharingDisplayPower.swift Tests/AssistIndicatorTests.swift -o "$tmp/indicator-tests"
"$tmp/indicator-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/Navigation.swift Launcher/ShareDisplay.swift Launcher/NoteTranscriber.swift Launcher/MeetingCapture.swift Launcher/NoteTake.swift Launcher/NoteAudio.swift Tests/NoteAudioTests.swift -o "$tmp/note-audio-tests"
"$tmp/note-audio-tests"
"${compiler[@]}" Launcher/NoteTranscriber.swift Tests/NoteTranscriberTests.swift -o "$tmp/note-transcriber-tests"
"$tmp/note-transcriber-tests"
"${compiler[@]}" Launcher/NoteTranscriber.swift Launcher/MeetingCapture.swift Launcher/NoteTake.swift Launcher/MeetingRecorder.swift Tests/MeetingTests.swift -o "$tmp/meeting-tests"
(cd "$tmp" && ./meeting-tests)
"${compiler[@]}" Launcher/Hub.swift Launcher/Navigation.swift Launcher/TimerBridge.swift Launcher/Permissions.swift Launcher/LoginItem.swift Launcher/ShareDisplay.swift Tests/PermissionsTests.swift -o "$tmp/permission-tests"
"$tmp/permission-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/PressPrompt.swift Tests/PressPromptTests.swift -o "$tmp/press-prompt-tests"
"$tmp/press-prompt-tests"
"${compiler[@]}" Launcher/Hub.swift Launcher/ShareDisplay.swift Launcher/ClipboardBridge.swift Launcher/MediaBridge.swift Launcher/Dashboard.swift Launcher/TimerBridge.swift Tests/HubTests.swift Tests/WebSmoke.swift -o "$tmp/hub-tests"
"$tmp/hub-tests" --press
codesign --verify --deep --strict bin/Luma.app
if [[ ${1:-} == --hub || ${1:-} == --web ]]; then
    LUMA_HOME="$tmp/test-home" "$tmp/hub-tests" "$1"
fi
