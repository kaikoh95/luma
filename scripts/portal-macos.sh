#!/bin/bash
# Install the dedicated portal. Account setup and DNS are separate operations.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
base="$HOME/Library/Application Support/LumaPortal"
data="$base/state"
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
node="${LUMA_NODE:-$(command -v node)}"
export LUMA_CLOUDFLARED="$(command -v cloudflared)"
test -x /usr/bin/sandbox-exec
test -s "$base/tunnel.json"
mkdir -p "$data" "$agents"
if [[ -f "$base/google-client-id" ]]; then cp "$base/google-client-id" "$data/google-client-id"; fi
if [[ ! -f "$base/supabase.json" ]]; then test -s "$data/google-client-id"; fi
stage="$(mktemp -d "$base/build.XXXXXXXX")"
app="$stage/app"
mkdir -p "$app/site/lib" "$app/site/public" "$stage/agents" "$stage/old"
cp -X scripts/portal-{web,tunnel}.sb "$app/"
cp -X site/lib/*.js "$app/site/lib/"
cp -X site/{server.js,package.json,package-lock.json} "$app/site/"
cp -X site/public/* web/assist.js web/usage-chart.js web/usage-chart.css web/usage-search.js "$app/site/public/"
cp -X "$node" "$app/node"
export PATH="$(dirname "$node"):$PATH"
if [[ -f "$base/supabase.json" ]]; then
  mkdir "$stage/client"
  cp -X site/client/*.js "$stage/client/"
  cp -X site/{package.json,package-lock.json,build-auth.js} "$stage/"
  (cd "$stage" && npm ci --include=dev --ignore-scripts --no-audit --no-fund && "$node" build-auth.js)
  cp -X "$stage/public/auth-client.js" "$app/site/public/"
  cp -X "$base/supabase.json" "$app/site/supabase.json"
fi
(cd "$app/site" && npm ci --ignore-scripts --no-audit --no-fund --omit=dev --bin-links=false)
python3 - "$base" "$stage" <<'PY'
import json,sys,os,plistlib,pathlib,uuid
base,stage=map(pathlib.Path,sys.argv[1:])
tunnel=str(uuid.UUID(json.loads((base/'tunnel.json').read_bytes())['TunnelID']))
app=base/'app'
data=base/'state'
socket=str(data/'portal.sock')
if len(socket.encode())>=104: raise ValueError('Portal socket path is too long')
config=base/'cloudflared.yml'
(stage/config.name).write_text(json.dumps({
    'tunnel':tunnel, 'credentials-file':str(base/'tunnel.json'),
    'ingress':[{'hostname':'luma.kaikoh.io','service':'unix:'+socket,'originRequest':{'httpHostHeader':'luma.kaikoh.io'}},{'service':'http_status:404'}],
    'no-autoupdate':True, 'loglevel':'error'
}))
for kind,command,params in [
  ('web',[str(app/'node'),'--permission','--allow-fs-read='+str(app/'site'),'--allow-fs-read='+str(data),'--allow-fs-write='+str(data),str(app/'site/server.js')],
   dict(APP_DIR=app,STATE_DIR=data)),
  ('tunnel',[os.environ['LUMA_CLOUDFLARED'],'tunnel','--config',str(config),'--no-autoupdate','run',tunnel],
   dict(CONFIG=config,CREDENTIAL=base/'tunnel.json',SOCKET=socket))
]:
    label='io.kaikoh.luma.portal.'+kind
    guard=['/usr/bin/sandbox-exec','-D','HOME_DIR='+str(pathlib.Path.home())]
    for key,value in params.items(): guard.extend(['-D',key+'='+str(value)])
    guard.extend(['-f',str(app/('portal-'+kind+'.sb'))])
    spec=dict(Label=label,ProgramArguments=guard+command,RunAtLoad=True,KeepAlive=True,ThrottleInterval=8,
              WorkingDirectory=str(app) if kind=='web' else '/',StandardErrorPath=str(base/(kind+'.log')),Umask=63)
    if kind=='web':spec['EnvironmentVariables']={'LUMA_PORTAL_DATA':str(data)}
    with (stage/'agents'/(label+'.plist')).open('wb') as out:plistlib.dump(spec,out)
PY
cloudflared tunnel --config "$stage/cloudflared.yml" ingress validate
web=io.kaikoh.luma.portal.web
tunnel=io.kaikoh.luma.portal.tunnel

# Check static assets and the provider settings before touching the running process.
(cd "$app" && LUMA_PORTAL_DATA="$data" /usr/bin/sandbox-exec -D "HOME_DIR=$HOME" -D "APP_DIR=$stage" -D "STATE_DIR=$data" \
    -f "$app/portal-web.sb" "$app/node" --input-type=module - <<'JS'
import {portal} from './site/server.js'
import {existsSync, readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const supabase=existsSync('site/supabase.json')?JSON.parse(readFileSync('site/supabase.json','utf8')):undefined
if(supabase!==undefined && (!supabase||Object.keys(supabase).some(k=>!['url','publishableKey','google','email','passkeys','signup','recovery','acl'].includes(k))))
  throw Error('Use only the public Supabase settings in supabase.json')
portal({dir:process.env.LUMA_PORTAL_DATA,supabase,secret:randomBytes(32).toString('base64url')}).close()
JS
) 2>&1 | cat
for label in "$web" "$tunnel"; do
    if [[ -f "$agents/$label.plist" ]]; then cp "$agents/$label.plist" "$stage/old/"; fi
    plutil -lint "$stage/agents/$label.plist" >/dev/null
done
if [[ -f "$base/cloudflared.yml" ]]; then cp "$base/cloudflared.yml" "$stage/old/"; fi
restart_tunnel=false
if ! cmp -s "$stage/agents/$tunnel.plist" "$agents/$tunnel.plist" ||
   ! cmp -s "$stage/cloudflared.yml" "$base/cloudflared.yml" ||
   ! cmp -s "$app/portal-tunnel.sb" "$base/app/portal-tunnel.sb" ||
   ! launchctl print "$domain/$tunnel" >/dev/null 2>&1; then restart_tunnel=true; fi

reload_service() {
    local label="$1"
    launchctl bootout "$domain/$label" 2>/dev/null || true
    if [[ ! -f "$agents/$label.plist" ]]; then return 0; fi
    for i in {1..12}; do
        if launchctl bootstrap "$domain" "$agents/$label.plist" 2>/dev/null; then return 0; fi
        sleep .5
    done
    return 1
}
check_portal() {
    curl -q -fsS --max-time 4 --unix-socket "$data/portal.sock" -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 127.0.0.1' \
      http://luma.kaikoh.io/api/session | "$node" -e 'process.stdin.once("data",s=>{const p=JSON.parse(s);if(!(p.clientId||p.supabase)||!p.nonce) process.exit(1)})'
}
rollback() {
    trap - ERR INT TERM
    set +e
    if [[ -d "$stage/old/app" ]]; then
        if [[ -d "$base/app" ]]; then mv "$base/app" "$stage/failed"; fi
        mv "$stage/old/app" "$base/app"
    fi
    for label in "$web" "$tunnel"; do
        if [[ -f "$stage/old/$label.plist" ]]; then cp "$stage/old/$label.plist" "$agents/"
        else rm -f "$agents/$label.plist"; fi
    done
    if [[ -f "$stage/old/cloudflared.yml" ]]; then cp "$stage/old/cloudflared.yml" "$base/"; fi
    reload_service "$web"
    if $restart_tunnel; then reload_service "$tunnel"; fi
    echo "Portal start failed. Restored previous configuration. See the private service logs." >&2
    exit 1
}
trap rollback ERR INT TERM
if [[ -d "$base/app" ]]; then mv "$base/app" "$stage/old/app"; fi
mv "$app" "$base/app"
cp "$stage/cloudflared.yml" "$base/"
cp "$stage/agents/"*.plist "$agents/"
reload_service "$web"
ready=false
for i in {1..38}; do
    sleep .3
    if check_portal 2>/dev/null; then ready=true; break; fi
done
if ! $ready; then rollback; fi
if $restart_tunnel; then
    reload_service "$tunnel"
    sleep 3
    launchctl print "$domain/$tunnel" | grep 'state = running' >/dev/null
fi
trap - ERR INT TERM
mv "$stage/old" "$base/previous-$(date +%Y%m%d-%H%M%S)-${stage##*.}"
rm -rf -- "$stage"
echo "Portal ready. Service available while this Mac is awake and logged in."
