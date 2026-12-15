#!/bin/bash
# Install or update a single, separate portal under the logged-in user.
# No DNS, tunnels, auth clients or subscriptions are created here.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
base="$HOME/Library/Application Support/LumaPortal"
data="$base/state"
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
node="${LUMA_NODE:-$(command -v node)}"
export LUMA_CLOUDFLARED="$(command -v cloudflared)"
test -s "$base/tunnel.json"
mkdir -p "$data" "$agents"
if [[ -f "$base/google-client-id" ]]; then cp "$base/google-client-id" "$data/google-client-id"; fi
test -s "$data/google-client-id"
stage="$(mktemp -d "$base/build.XXXXXXXX")"
mkdir -p "$stage/site/lib" "$stage/site/public"
cp -X site/lib/*.js "$stage/site/lib/"
cp -X site/{server.js,package.json,package-lock.json} "$stage/site/"
cp -X site/public/* web/assist.js "$stage/site/public/"
cp -X "$node" "$stage/node"
(cd "$stage/site" && PATH="$(dirname "$node"):$PATH" npm ci --ignore-scripts --no-audit --no-fund --omit=dev --bin-links=false)
python3 - "$base" "$agents" <<'PY'
import json,sys,os,plistlib,pathlib,uuid
base,agents=map(pathlib.Path,sys.argv[1:])
tunnel=str(uuid.UUID(json.loads((base/'tunnel.json').read_bytes())['TunnelID']))
app=base/'app'
data=base/'state'
socket=str(data/'portal.sock')
if len(socket.encode())>=104: raise ValueError('Portal socket path is too long')
config=base/'cloudflared.yml'
config.write_text(json.dumps({
    'tunnel':tunnel, 'credentials-file':str(base/'tunnel.json'),
    'ingress':[{'hostname':'luma.kaikoh.io','service':'unix:'+socket,'originRequest':{'httpHostHeader':'luma.kaikoh.io'}},{'service':'http_status:404'}],
    'no-autoupdate':True, 'loglevel':'error'
}))
for kind,command in [
  ('web',[str(app/'node'),'--permission','--allow-fs-read='+str(app/'site'),'--allow-fs-read='+str(data),'--allow-fs-write='+str(data),str(app/'site/server.js')]),
  ('tunnel',[os.environ['LUMA_CLOUDFLARED'],'tunnel','--config',str(config),'--no-autoupdate','run',tunnel])
]:
    label='io.kaikoh.luma.portal.'+kind
    spec=dict(Label=label,ProgramArguments=command,RunAtLoad=True,KeepAlive=True,ThrottleInterval=8,
              WorkingDirectory=str(base),StandardErrorPath=str(base/(kind+'.log')),Umask=63)
    if kind=='web':spec['EnvironmentVariables']={'LUMA_PORTAL_DATA':str(data)}
    with (agents/(label+'.plist')).open('wb') as out:plistlib.dump(spec,out)
PY
cloudflared tunnel --config "$base/cloudflared.yml" ingress validate
web=io.kaikoh.luma.portal.web
tunnel=io.kaikoh.luma.portal.tunnel
start_portal() {
    if launchctl print "$domain/$web" >/dev/null 2>&1; then
        launchctl kickstart -k "$domain/$web"
        return
    fi
    for i in {1..12}; do
        if launchctl bootstrap "$domain" "$agents/$web.plist"; then return 0; fi
        sleep .5
    done
    return 1
}
backup="$base/previous-$(date +%Y%m%d-%H%M%S)"
if [[ -d "$base/app" ]]; then mv "$base/app" "$backup"; fi
mv "$stage" "$base/app"
start_portal || echo "Checking for a late service start…" >&2
check_portal() {
  curl -q -fsS --unix-socket "$data/portal.sock" -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 127.0.0.1' \
    http://luma.kaikoh.io/api/session | "$node" -e 'process.stdin.on("data",s=>{if(!JSON.parse(s).clientId) process.exit(1)})'
}
for i in {1..35}; do
    sleep .25
    if check_portal 2>/dev/null; then
        if ! launchctl print "$domain/$tunnel" >/dev/null 2>&1; then
            launchctl bootstrap "$domain" "$agents/$tunnel.plist"
        fi
        echo "Portal ready. Service available while this Mac is awake and logged in."
        exit 0
    fi
done
launchctl bootout "$domain/$web" 2>/dev/null || true
mv "$base/app" "$stage"
if [[ -d "$backup" ]]; then mv "$backup" "$base/app"; start_portal; fi
echo "Portal failed its startup check. See web.log in the portal directory." >&2
exit 1
