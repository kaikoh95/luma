#!/bin/bash
# A temporary Mac user directory and non-sensitive fixture files only.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
# Inherited log files can live in protected directories. Use pipes for child output.
exec > >(cat) 2> >(cat >&2)
guard="$PWD/scripts"
# The installer runs below behind stand-ins for launchctl, npm and
# cloudflared. A stand-in protects nothing once the installer names such a
# program by its path or searches another directory first, so an installer
# that does either is refused here, before anything runs.
if grep -En '/(launchctl|npm|cloudflared)([^A-Za-z0-9_.-]|$)' "$guard/portal-macos.sh" >&2; then
    echo "The installer names a service program by its path. This check cannot run it safely." >&2
    exit 1
fi
if grep -E '(^|[^A-Za-z0-9_])PATH=' "$guard/portal-macos.sh" | grep -Fvx 'export PATH="$(dirname "$node"):$PATH"' >&2; then
    echo "The installer changes PATH in a way this check does not know. This check cannot run it safely." >&2
    exit 1
fi
fixture="$(mktemp -d /tmp/lumaguard.XXXXXXXX)"
fixture="$(cd "$fixture" && pwd -P)"
home="$fixture/home"
tools="$fixture/tools"
# Stop the web process this check started, then remove the fixture.
cleanup() {
    if [[ -f "$tools/agent.py" ]]; then /usr/bin/python3 -I -B "$tools/agent.py" stop 2>/dev/null || true; fi
    rm -rf -- "$fixture"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
base="$home/Library/Application Support/LumaPortal"
mkdir -p "$base/app" "$base/state" "$home/Documents"
touch "$home/Documents/private.txt" "$base/app/web.txt" "$base/state/state.txt" "$base/cloudflared.yml" "$base/tunnel.json" "$base/state/portal.sock"
verify='import fs from "node:fs"
const [home,base,service]=process.argv.slice(1)
const allowed=f=>fs.readFileSync(base+"/"+f)
function denied(action){
  try { action() } catch(e) { if(e.code==="EPERM"||e.code==="EACCES")return; throw e }
  throw Error("Unexpected access to fixture")
}
denied(()=>fs.readFileSync(home+"/Documents/private.txt"))
denied(()=>fs.writeFileSync(home+"/Documents/another.txt","dummy"))
if(service==="web"){
  allowed("app/web.txt")
  allowed("state/state.txt")
  fs.writeFileSync(base+"/state/receipt.txt","dummy")
  denied(()=>fs.writeFileSync(base+"/app/web.txt","dummy"))
  denied(()=>allowed("tunnel.json"))
}else{
  allowed("cloudflared.yml")
  allowed("tunnel.json")
  allowed("state/portal.sock")
  denied(()=>allowed("state/state.txt"))
  denied(()=>allowed("app/web.txt"))
}
console.log(service+" file policy OK")'
node="${LUMA_NODE:-$(command -v node)}"
cp -X "$node" "$base/app/node"
# These local restrictions also apply to node itself, so run in the application directory.
(cd "$base/app" && /usr/bin/sandbox-exec -D "HOME_DIR=$home" -D "APP_DIR=$base/app" -D "STATE_DIR=$base/state" \
  -f "$guard/portal-web.sb" ./node --input-type=module -e "$verify" "$home" "$base" web)
# Install into a second temporary home with the installer itself, so the
# layout and the launch command under test are the ones a host gets. The
# real launchctl would act on this Mac's own portal, so stand-ins take the
# place of launchctl, npm and cloudflared, and nothing may reach past them.
host="$fixture/host"
install="$host/Library/Application Support/LumaPortal"
if [[ ! -f site/node_modules/jose/package.json || ! -x site/node_modules/.bin/esbuild ]]; then
    echo "Install the site packages first: run npm ci --prefix site --include=dev" >&2
    exit 1
fi
mkdir -p "$install" "$tools"
echo '{"TunnelID":"00000000-0000-4000-8000-000000000000"}' > "$install/tunnel.json"
echo '1-fixture.apps.googleusercontent.com' > "$install/google-client-id"
# The installer puts its Node's directory first on PATH. With Node among the
# stand-ins, the npm beside the real Node stays out of reach.
cp -X "$node" "$tools/node"
ln -s "$PWD/site/node_modules" "$tools/packages"
printf '#!/bin/bash\nexit 0\n' > "$tools/cloudflared"
# The installer's production install, copied from the checkout's packages.
# Copies and not links, because the sandbox cannot read the checkout.
cat > "$tools/npm" <<'NPM'
#!/bin/bash
here="$(dirname "$0")"
case " $* " in
    " ci "*" --omit=dev "*) exec "$here/node" "$here/production.cjs" "$here/packages" ;;
    *) echo "The check has no stand-in for: npm $*" >&2; exit 64 ;;
esac
NPM
cat > "$tools/production.cjs" <<'JS'
const {cpSync,existsSync,readFileSync}=require('node:fs')
const {join}=require('node:path')
for(const [path,entry] of Object.entries(JSON.parse(readFileSync('package-lock.json','utf8')).packages)){
  if(!path || entry.dev || entry.optional || entry.devOptional) continue
  if(!path.startsWith('node_modules/')) throw Error('Unexpected package path '+path)
  const from=join(process.argv[2],path.slice('node_modules/'.length))
  if(!existsSync(join(from,'package.json'))){
    console.error('Install the site packages first: run npm ci --prefix site --include=dev')
    process.exit(1)
  }
  cpSync(from,path,{recursive:true})
}
JS
# What launchd does with the web LaunchAgent, for this one process: its
# command, directory, environment, umask and error log, a session of its own
# and no file of the caller left open, so the installer's lock is not held.
cat > "$tools/agent.py" <<'PY'
import os,plistlib,signal,subprocess,sys,time
tools=os.path.dirname(os.path.realpath(__file__))
fixture=os.path.dirname(tools)
record=os.path.join(tools,'web.pid')
def spec(path):
    with open(path,'rb') as source: return plistlib.load(source)
def environment(agent):
    return dict(agent.get('EnvironmentVariables',{}),HOME=os.environ['HOME'],PATH='/usr/bin:/bin:/usr/sbin:/sbin')
def running(pid):
    # Only a process whose command names this fixture is ours to stop.
    found=subprocess.run(['/bin/ps','-p',str(pid),'-o','command='],stdout=subprocess.PIPE,universal_newlines=True)
    return found.returncode==0 and fixture in found.stdout
def start(path):
    agent=spec(path)
    if not agent['Label'].endswith('.web'): return 0
    if os.path.exists(record): return 1
    os.umask(agent['Umask'])
    with open(agent['StandardErrorPath'],'ab') as log:
        child=subprocess.Popen(agent['ProgramArguments'],cwd=agent['WorkingDirectory'],env=environment(agent),
            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=log,start_new_session=True,close_fds=True)
    with open(record,'w') as out: out.write(str(child.pid))
    return 0
def stop():
    if not os.path.exists(record): return 1
    with open(record) as source: pid=int(source.read())
    for attempt in range(100):
        if not running(pid): break
        if attempt in (0,60):
            try: os.kill(pid,signal.SIGKILL if attempt else signal.SIGTERM)
            except ProcessLookupError: pass
        time.sleep(.1)
    else:
        print('The web process '+str(pid)+' did not stop.',file=sys.stderr)
        return 1
    os.remove(record)
    return 0
def run(path,script):
    # The web LaunchAgent's own command with another script in server.js's place.
    # A test that never ends would hold this check forever, so it gets a limit.
    agent=spec(path)
    try:
        return subprocess.run(agent['ProgramArguments'][:-1]+[script],cwd=agent['WorkingDirectory'],
            env=dict(environment(agent),TMPDIR=agent['EnvironmentVariables']['LUMA_PORTAL_DATA']),timeout=120).returncode
    except subprocess.TimeoutExpired:
        print(os.path.basename(script)+' did not finish in two minutes.',file=sys.stderr)
        return 1
action,rest=sys.argv[1],sys.argv[2:]
if action=='bootstrap': sys.exit(start(rest[1]))
if action=='bootout': sys.exit(stop() if rest[0].endswith('.web') else 0)
if action=='print': print('state = running'); sys.exit(0)
if action=='stop': sys.exit(stop())
if action=='run': sys.exit(run(*rest))
print('The check has no stand-in for: launchctl '+' '.join(sys.argv[1:]),file=sys.stderr)
sys.exit(64)
PY
printf '#!/bin/bash\nexec /usr/bin/python3 -I -B "$(dirname "$0")/agent.py" "$@"\n' > "$tools/launchctl"
chmod 700 "$tools/cloudflared" "$tools/npm" "$tools/launchctl"
hosted=(env -i "HOME=$host" "PATH=$tools:/usr/bin:/bin" "LUMA_NODE=$tools/node")
for name in launchctl npm cloudflared; do
    if [[ "$("${hosted[@]}" /bin/bash -c 'command -v "$0"' "$name")" != "$tools/$name" ]]; then
        echo "The stand-in for $name is not first on PATH. This check cannot run the installer safely." >&2
        exit 1
    fi
done
if ! "${hosted[@]}" /bin/bash "$guard/portal-macos.sh"; then
    if [[ -f "$install/web.log" ]]; then cat "$install/web.log" >&2; fi
    echo "The installer could not start the portal in the temporary home." >&2
    exit 1
fi
# Ask the way the tunnel does, at the host name and socket the installer generated.
route="$("$node" -e 'const i=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).ingress[0];console.log(i.hostname+"\n"+i.service.replace(/^unix:/,""))' "$install/cloudflared.yml")"
status="$(curl -q --noproxy '*' -sS --max-time 4 -o /dev/null -w '%{http_code}' --unix-socket "${route#*$'\n'}" \
  -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 127.0.0.1' "http://${route%%$'\n'*}/api/session" || true)"
if [[ "$status" != 200 ]]; then
    cat "$install/web.log" >&2
    echo "The web process answered $status over the private socket." >&2
    exit 1
fi
echo "The web process answered over the private socket."
/usr/bin/python3 -I -B "$tools/agent.py" stop
# Run registration, pairing, revocation and restart tests under both layers,
# on the installed files and with the web LaunchAgent's own command.
cp site/tasks.test.js site/history.test.js "$install/app/site/"
# Include the account test's portal and coordinator imports inside the disposable fixture.
site/node_modules/.bin/esbuild site/account-links.test.js --bundle --platform=node --format=esm \
  --external:jose --outfile="$install/app/site/account-links.test.js" --log-level=warning
for name in tasks history account-links; do
    HOME="$host" /usr/bin/python3 -I -B "$tools/agent.py" run "$host/Library/LaunchAgents/io.kaikoh.luma.portal.web.plist" \
      "$install/app/site/$name.test.js"
done
cp -X "$node" "$fixture/node"
(cd / && /usr/bin/sandbox-exec -D "HOME_DIR=$home" -D "CONFIG=$base/cloudflared.yml" -D "CREDENTIAL=$base/tunnel.json" \
  -D "SOCKET=$base/state/portal.sock" -f "$guard/portal-tunnel.sb" "$fixture/node" --input-type=module -e "$verify" "$home" "$base" tunnel)
