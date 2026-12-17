#!/bin/bash
# A temporary Mac user directory and non-sensitive fixture files only.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
# Inherited log files can live in protected directories. Use pipes for child output.
exec > >(cat) 2> >(cat >&2)
fixture="$(mktemp -d /tmp/lumaguard.XXXXXXXX)"
fixture="$(cd "$fixture" && pwd -P)"
home="$fixture/home"
trap 'rm -rf -- "$fixture"' EXIT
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
guard="$PWD/scripts"
(cd "$base/app" && /usr/bin/sandbox-exec -D "HOME_DIR=$home" -D "APP_DIR=$base/app" -D "STATE_DIR=$base/state" \
  -f "$guard/portal-web.sb" ./node --input-type=module -e "$verify" "$home" "$base" web)
# Run registration, pairing, revocation and restart tests under both layers.
mkdir -p "$base/app/site/node_modules" "$base/app/site/public" "$base/app/hub" "$base/app/web"
cp "$guard/../site/public/passport-session.js" "$base/app/site/public/"
cp "$guard/../hub/universe-store.js" "$base/app/hub/"
cp "$guard/../web/universe-crypto.js" "$base/app/web/"
cp -R "$guard/../site/lib" "$guard/../site/tasks.test.js" "$guard/../site/history.test.js" "$guard/../site/package.json" "$base/app/site/"
# Include the account test's portal and coordinator imports inside the disposable fixture.
site/node_modules/.bin/esbuild site/account-links.test.js --bundle --platform=node --format=esm \
  --external:jose --outfile="$base/app/site/account-links.test.js" --log-level=warning
cp -R "$guard/../site/node_modules/jose" "$base/app/site/node_modules/"
(cd "$base/app" && TMPDIR="$base/state" /usr/bin/sandbox-exec -D "HOME_DIR=$home" -D "APP_DIR=$base/app" -D "STATE_DIR=$base/state" \
  -f "$guard/portal-web.sb" ./node --permission --allow-fs-read="$base/app/site" --allow-fs-read="$base/app/hub" --allow-fs-read="$base/app/web" --allow-fs-read="$base/state" --allow-fs-write="$base/state" --input-type=module -e 'await import("./site/tasks.test.js"); await import("./site/history.test.js"); await import("./site/account-links.test.js")')
cp -X "$node" "$fixture/node"
(cd / && /usr/bin/sandbox-exec -D "HOME_DIR=$home" -D "CONFIG=$base/cloudflared.yml" -D "CREDENTIAL=$base/tunnel.json" \
  -D "SOCKET=$base/state/portal.sock" -f "$guard/portal-tunnel.sb" "$fixture/node" --input-type=module -e "$verify" "$home" "$base" tunnel)
