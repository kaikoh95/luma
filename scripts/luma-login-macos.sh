#!/bin/bash
# Install a per-user companion for /Applications/Luma.app. Never start a second
# hub or invoke a browser. The portal and tunnel have separate service labels.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
cd "$(dirname "$0")"
label=local.luma.mac.login
domain="gui/$(id -u)"
base="$HOME/Library/Application Support/LumaLogin"
agent="$HOME/Library/LaunchAgents/$label.plist"
paused="$base/paused.plist"
helper="$base/luma-health"
app=/Applications/Luma.app
stage=""

function cleanup_stage() {
    if [[ -d "$stage" ]]; then
        for entry in "$stage/luma-health" "$stage/agent.plist"; do
            if [[ -f "$entry" ]]; then unlink "$entry"; fi
        done
        rmdir "$stage"
    fi
}
trap cleanup_stage EXIT

function fail_login() {
    echo "$1" >&2
    exit 1
}

function compile_helper() {
    xcrun swiftc -swift-version 5 -parse-as-library -O -target "$(uname -m)-apple-macos14.0" \
        -file-prefix-map "$PWD=." luma-health-macos.swift -o "$stage/luma-health"
    codesign --force --sign - --timestamp=none --identifier "$label" "$stage/luma-health"
    codesign --verify --strict "$stage/luma-health"
}

function write_agent() {
    local file="$stage/agent.plist"
    plutil -create xml1 "$file"
    plutil -insert Label -string "$label" "$file"
    plutil -insert ProgramArguments -json '[]' "$file"
    plutil -insert ProgramArguments.0 -string "$1" "$file"
    plutil -insert ProgramArguments.1 -string '--watch' "$file"
    plutil -insert RunAtLoad -bool true "$file"
    plutil -insert KeepAlive -bool true "$file"
    plutil -insert LimitLoadToSessionType -string Aqua "$file"
    plutil -insert ThrottleInterval -integer 15 "$file"
    plutil -insert Umask -integer 63 "$file"
    plutil -lint "$file" >/dev/null
}

function loaded_login() {
    launchctl print "$domain/$label" >/dev/null 2>&1
}

function stop_helper() {
    if loaded_login; then
        launchctl bootout "$domain/$label"
        for _ in {1..40}; do
            if ! loaded_login; then return; fi
            sleep 0.15
        done
        fail_login "Luma login helper is still stopping. Try again shortly."
    fi
}

function check_app() {
    [[ -d "$app" && ! -L "$app" && -x "$app/Contents/MacOS/Luma" && -x "$app/Contents/Resources/node" ]] ||
        fail_login "Install a bundled Luma.app in Applications first."
    [[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == local.luma.mac ]] ||
        fail_login "The installed app is not Luma."
    codesign --verify --deep --strict "$app"
}

function clear_status() {
    for entry in "$base/status" "$base/quit-session"; do
        if [[ -f "$entry" ]]; then unlink "$entry"; fi
    done
}

function load_helper() {
    clear_status
    launchctl enable "$domain/$label"
    launchctl bootstrap "$domain" "$agent"
    echo "Luma login and recovery enabled for this user. Check status in a few seconds."
}

function login_status() {
    if [[ -f "$paused" && ! -f "$agent" ]]; then echo "Paused. Use resume to start again."; return; fi
    if [[ ! -f "$agent" ]]; then echo "Disabled."; return; fi
    if ! loaded_login; then echo "Installed but inactive. Check Login Items or use resume."; return; fi
    local value=""
    if [[ -r "$base/status" ]]; then IFS= read -r value < "$base/status" || true; fi
    case "$value" in
        healthy) echo "Enabled. Luma and its hub are healthy." ;;
        checking) echo "Enabled. Waiting for a healthy Luma hub." ;;
        quit) echo "Enabled. Luma quit normally. Waiting for manual launch or the next login." ;;
        conflict) echo "Enabled. Port 9043 is occupied by an unverified process. No action taken." ;;
        other-copy) echo "Enabled. A different or duplicate copy is running. No action taken." ;;
        waiting) echo "Enabled. Waiting before retrying Luma." ;;
        stopping) echo "Enabled. Recovering an unhealthy Luma instance." ;;
        missing) echo "Enabled. The bundled Luma app is unavailable in Applications." ;;
        launch-error) echo "Enabled. Launch failed. Open the installed app manually and check macOS notices." ;;
        limited) echo "Enabled. The hub is healthy but exit status monitoring is unavailable." ;;
        *) echo "Enabled. Starting the login helper." ;;
    esac
}

[[ $# == 1 && "$(uname -s)" == Darwin ]] ||
    fail_login "Usage on macOS: scripts/luma-login-macos.sh enable | status | pause | resume | disable | test"
if [[ "$1" == test ]]; then
    stage="$(mktemp -d "${TMPDIR:-/tmp}/luma-login-test.XXXXXXXX")"
    compile_helper
    write_agent "$stage/luma-health"
    [[ "$(plutil -extract ProgramArguments.1 raw "$stage/agent.plist")" == --watch ]]
    "$stage/luma-health" --test
    exit 0
fi

[[ "$EUID" -ne 0 && "$HOME" == /* ]] || fail_login "Run as the logged-in Mac user without sudo."
[[ ! -L "$base" && ! -L "$agent" && ! -L "$paused" ]] || fail_login "Unexpected login configuration symlink."
case "$1" in
    status) login_status ;;
    enable|install)
        check_app
        mkdir -p "$base" "$(dirname "$agent")"
        chmod 700 "$base"
        stage="$(mktemp -d "$base/stage.XXXXXXXX")"
        compile_helper
        write_agent "$helper"
        stop_helper
        mv "$stage/luma-health" "$helper"
        mv "$stage/agent.plist" "$agent"
        if [[ -f "$paused" ]]; then unlink "$paused"; fi
        load_helper
        ;;
    pause)
        stop_helper
        if [[ -f "$agent" ]]; then mv "$agent" "$paused"; fi
        echo "Login and recovery paused. A running Luma app stays open."
        ;;
    resume)
        check_app
        [[ -x "$helper" && ( -f "$paused" || -f "$agent" ) ]] || fail_login "Run enable first."
        codesign --verify --strict "$helper"
        stop_helper
        if [[ -f "$paused" ]]; then mv "$paused" "$agent"; fi
        load_helper
        ;;
    disable|uninstall)
        stop_helper
        clear_status
        for entry in "$agent" "$paused" "$helper"; do
            if [[ -f "$entry" ]]; then unlink "$entry"; fi
        done
        if [[ -d "$base" ]]; then rmdir "$base" 2>/dev/null || true; fi
        echo "Login and recovery disabled. Luma and its data are unchanged."
        ;;
    *) fail_login "Choose enable, status, pause, resume, disable or test." ;;
esac
