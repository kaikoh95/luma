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
[[ ! -L "$base/.deploy.lock" && ! -L "$base/app" && ( ! -e "$base/app" || -d "$base/app" ) ]]
exec 9>>"$base/.deploy.lock"
lockf -t 0 9 || { echo "A portal installation is already running." >&2; exit 1; }
# One transaction at a time. A forced shutdown may leave the only copy
# of the old app here. Never reuse or remove an unclaimed transaction.
stage="$base/build.pending"
mkdir "$stage" || { echo "Cannot create the portal staging directory. Check build.pending before retrying." >&2; exit 1; }
retain=false
cleanup_stage() {
    if ! $retain; then rm -rf -- "$stage"; fi
}
trap cleanup_stage EXIT
trap 'exit 1' INT TERM HUP
if [[ -f "$base/google-client-id" ]]; then cp "$base/google-client-id" "$data/google-client-id"; fi
if [[ ! -f "$base/supabase.json" ]]; then test -s "$data/google-client-id"; fi
app="$stage/app"
mkdir -p "$app/site/lib" "$app/site/public" "$app/hub" "$app/web" "$stage/agents" "$stage/old"
cp -X scripts/portal-{web,tunnel}.sb "$app/"
cp -X site/lib/*.js "$app/site/lib/"
cp -X hub/universe-store.js "$app/hub/"
cp -X web/universe-crypto.js "$app/web/"
cp -X site/{server.js,package.json,package-lock.json} "$app/site/"
cp -X site/public/* web/install-page.{js,css} web/install-public.html web/builds.js web/release.js web/note-{editor,recorder,library,source}.{js,css} web/note-passages.js web/note-previews.js web/note-rich.js web/note-attachments.js web/agent-routing.{js,css} web/note-lines.js web/assist.js web/session-view.js web/session-view.css web/run-stream.js web/usage-chart.js web/usage-chart.css web/usage-search.js web/agent-files.js web/schedule-time.js web/usage-report.js web/table-data.js web/table-preview.js web/table-preview.css web/work-preview.js web/work-preview.css web/workspace-home.css web/chat-history.js web/desktop-button.js web/chat-rich.js web/chat-rich.css web/host-{move.js,move.css,plan.js} web/workflows.{js,css} web/workflow-plan.js web/workflow-canvas.{js,css} web/constellation.{js,css} web/diagram.js web/diagram-export.js web/account-methods.js web/phone-preview.js web/chat-remotes.js web/browser-review.{js,css} web/browser-surface.{js,css} web/conductor.{js,css} web/voice-session.js web/sidebar.js web/icons.js web/lucide-LICENSE.txt web/theme.js web/theme.css web/tmux-card.js web/universe-{client,crypto,page}.js web/universe.css "$app/site/public/"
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
(cd "$app/site" && npm ci --ignore-scripts --no-audit --no-fund --omit=dev --omit=optional --bin-links=false)
# Ship only the matching browser module, worker and license.
pdf="$app/site/node_modules/pdfjs-dist"
mv "$pdf" "$stage/pdfjs-dist"
mkdir -p "$pdf/build"
cp -X "$stage/pdfjs-dist/LICENSE" "$pdf/"
cp -X "$stage/pdfjs-dist/build/"{pdf.min.mjs,pdf.worker.min.mjs} "$pdf/build/"
if [[ -f "$app/site/node_modules/.package-lock.json" ]]; then rm "$app/site/node_modules/.package-lock.json"; fi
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
  ('web',[str(app/'node'),'--permission','--allow-fs-read='+str(app/'site'),'--allow-fs-read='+str(app/'hub'),'--allow-fs-read='+str(app/'web'),'--allow-fs-read='+str(data),'--allow-fs-write='+str(data),str(app/'site/server.js')],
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

# Build the smoke test against an empty directory. The active registry and
# chat migration queue belong exclusively to the running portal.
mkdir "$stage/preflight"
(cd "$app" && LUMA_PORTAL_DATA="$stage/preflight" /usr/bin/sandbox-exec -D "HOME_DIR=$HOME" -D "APP_DIR=$stage" -D "STATE_DIR=$stage/preflight" \
    -f "$app/portal-web.sb" "$app/node" --input-type=module - <<'JS'
import {portal} from './site/server.js'
import {existsSync, readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const supabase=existsSync('site/supabase.json')?JSON.parse(readFileSync('site/supabase.json','utf8')):undefined
if(supabase!==undefined && (!supabase||Object.keys(supabase).some(k=>!['url','publishableKey','passportClientId','google','email','passkeys','signup','recovery','acl','preservedFor','preservedSubjects'].includes(k))))
  throw Error('Unsupported Supabase settings. Never include provider or service secrets.')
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
      http://luma.kaikoh.io/api/session | "$node" -e 'const p=JSON.parse(require("node:fs").readFileSync(0,"utf8"));if(!(p.clientId||p.supabase)||!p.nonce) process.exit(1)'
}
restore_config() {
    local saved="$1" path="$2"
    if [[ -f "$stage/old/$saved" ]]; then
        cp "$stage/old/$saved" "$path" || restore_failed=true
    else
        rm -f "$path" || restore_failed=true
    fi
}
rollback() {
    trap - ERR
    trap '' INT TERM HUP
    set +e
    restore_failed=false
    if [[ -d "$stage/old/app" ]]; then
        if [[ -d "$base/app" ]]; then mv "$base/app" "$stage/failed" || restore_failed=true; fi
        if ! $restore_failed; then mv "$stage/old/app" "$base/app" || restore_failed=true; fi
    elif [[ ! -d "$app" && -d "$base/app" ]]; then
        mv "$base/app" "$stage/failed" || restore_failed=true
    fi
    for label in "$web" "$tunnel"; do
        restore_config "$label.plist" "$agents/$label.plist"
    done
    restore_config cloudflared.yml "$base/cloudflared.yml"
    reload_service "$web" || restore_failed=true
    if $restart_tunnel; then reload_service "$tunnel" || restore_failed=true; fi
    if $restore_failed; then
        echo "Portal recovery incomplete. Inspect build.pending and the private service logs." >&2
    else
        retain=false
        echo "Portal start failed. Restored previous configuration. See the private service logs." >&2
    fi
    exit 1
}
retain=true
trap rollback ERR INT TERM HUP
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
trap - ERR INT TERM HUP
retain=false
echo "Portal ready. Service available while this Mac is awake and logged in."
