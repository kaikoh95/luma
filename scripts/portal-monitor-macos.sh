#!/bin/bash
# Manage the optional health check only. Never install or bootstrap the portal itself.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
[[ "$(uname -s)" == Darwin && "$(id -u)" != 0 ]] || {
    echo "Run as the logged-in Mac user." >&2; exit 1;
}
source_dir="$(cd "$(dirname "$0")" && pwd -P)"
base="$HOME/Library/Application Support/LumaPortal"
monitor="$base/monitor"
agents="$HOME/Library/LaunchAgents"
label=io.kaikoh.luma.portal.monitor
plist="$agents/$label.plist"
domain="gui/$(id -u)"
target="$domain/$label"
loaded() { /bin/launchctl print "$1" >/dev/null 2>&1; }
remove_job() {
    if loaded "$target"; then
        /bin/launchctl bootout "$target"
    fi
}
case "${1:-}" in
    status)
        for agent in web tunnel monitor; do
            if loaded "$domain/io.kaikoh.luma.portal.$agent"; then
                echo "$agent  loaded"
            else
                echo "$agent  unloaded"
            fi
        done
        if [[ -f "$monitor/portal-monitor.py" ]]; then
            /usr/bin/python3 -I -B -S "$monitor/portal-monitor.py" status
        fi
        ;;
    uninstall)
        remove_job
        rm -f -- "$plist" "$monitor/portal-monitor.py" "$monitor/portal-monitor.sb" "$monitor/health/status.json"
        rmdir "$monitor/health" "$monitor" 2>/dev/null || true
        echo "Monitor removed. The portal agents were left unchanged."
        ;;
    install)
        for agent in web tunnel; do
            [[ -f "$agents/io.kaikoh.luma.portal.$agent.plist" ]] || {
                echo "Install both portal agents first." >&2; exit 1;
            }
        done
        [[ -d "$base" && ! -L "$monitor" && ! -L "$monitor/health" ]]
        mkdir -p "$monitor/health"
        chmod 700 "$monitor" "$monitor/health"
        stage="$(mktemp -d "$monitor/install.XXXXXXXX")"
        trap 'rm -rf -- "$stage"' EXIT
        for file in portal-monitor.py portal-monitor.sb; do
            install -m 600 "$source_dir/$file" "$stage/$file"
        done
        guard=(/usr/bin/sandbox-exec -D "HOME_DIR=$HOME" -D "MONITOR_DIR=$monitor" -D "SOCKET=$base/state/portal.sock")
        # Check the guarded, isolated system interpreter before stopping an older monitor.
        (cd / && "${guard[@]}" -f "$stage/portal-monitor.sb" /usr/bin/python3 -I -B -S "$stage/portal-monitor.py" status >/dev/null)
        /usr/bin/python3 -I -B -S - "$stage/agent.plist" "$label" "$monitor" "${guard[@]}" <<'PY'
import plistlib,sys
path,label,monitor,*guard=sys.argv[1:]
args=guard+["-f",monitor+"/portal-monitor.sb","/usr/bin/python3","-I","-B","-S",monitor+"/portal-monitor.py","tick"]
spec=dict(Label=label,ProgramArguments=args,RunAtLoad=True,StartInterval=60,
          ProcessType="Background",WorkingDirectory="/",Umask=63,
          StandardOutPath="/dev/null",StandardErrorPath="/dev/null")
with open(path,"xb") as f:
    plistlib.dump(spec,f)
PY
        plutil -lint "$stage/agent.plist" >/dev/null
        remove_job
        mv -f "$stage/portal-monitor.py" "$stage/portal-monitor.sb" "$monitor/"
        mv -f "$stage/agent.plist" "$plist"
        /bin/launchctl bootstrap "$domain" "$plist"
        echo "Monitor installed for this user. The first sample is scheduled now."
        ;;
    *)
        echo "Usage: $0 install|status|uninstall" >&2
        exit 2
        ;;
esac
