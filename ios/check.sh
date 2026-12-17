#!/bin/bash
# Unsigned build and real, isolated client-to-hub test. No phones or signing accounts required.
set -euo pipefail
cd "$(dirname "$0")"
node Tests/check.mjs
node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
const root = 'Luma/Assets.xcassets/AppIcon.appiconset/'
const { images } = JSON.parse(readFileSync(root + 'Contents.json', 'utf8'))
assert.deepEqual(images.map(image => image.appearances?.[0]?.value ?? 'default'), ['default', 'dark'])
for (const image of images) {
  const png = readFileSync(root + image.filename)
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  assert.equal(png.readUInt32BE(16), 1024)
  assert.equal(png.readUInt32BE(20), 1024)
  assert.equal(png[25], 2, 'iOS icons must use opaque RGB')
}
NODE
build="$PWD/.build"
sdk="${1:-iphonesimulator}"
case "$sdk" in
  iphonesimulator|iphoneos) ;;
  *) echo "Usage: ios/check.sh [iphonesimulator|iphoneos]" >&2; exit 2 ;;
esac
mkdir -p "$build"
extra=(ARCHS=arm64 SDK_STAT_CACHE_ENABLE=NO)
# The SDK can compile Swift without a simulator runtime. actool needs a runtime for asset thinning.
if ! xcrun simctl list runtimes available | grep -q '^iOS '; then
  echo 'No simulator runtime. Checking app, widget and shortcuts without the icon catalog.'
  extra+=(EXCLUDED_SOURCE_FILE_NAMES=Assets.xcassets ASSETCATALOG_COMPILER_APPICON_NAME=)
  for file in Luma/Assets.xcassets/{,*/}Contents.json; do node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$file"; done
fi
xcodebuild -quiet -parallelizeTargets -project Luma.xcodeproj -target Luma -sdk "$sdk" -configuration Debug \
  SYMROOT="$build" OBJROOT="$build/obj-$sdk" CODE_SIGNING_ALLOWED=NO "${extra[@]}" build
app="$build/Debug-$sdk/Luma.app"
test -x "$app/Luma"
plutil -extract CFBundleURLTypes json -o - "$app/Info.plist" | node -e '
  const types = JSON.parse(require("node:fs").readFileSync(0,"utf8"))
  const schemes = types.flatMap(t => t.CFBundleURLSchemes)
  require("node:assert/strict").deepEqual(schemes.sort(), ["luma", "lumaquick"])
'
plutil -extract UTExportedTypeDeclarations json -o - "$app/Info.plist" | node -e '
  const types = JSON.parse(require("node:fs").readFileSync(0,"utf8"))
  const key = types.find(type => type.UTTypeIdentifier === "io.kaikoh.luma.browser-key")
  require("node:assert/strict").deepEqual(key.UTTypeTagSpecification["public.filename-extension"], ["lumakey"])
'
test -x "$app/PlugIns/LumaQuick.appex/LumaQuick"
test -e "$app/Metadata.appintents"
test -e "$app/PlugIns/LumaQuick.appex/orb.png"
echo "PASS · unsigned $sdk app, Shortcuts metadata and embedded widget"
