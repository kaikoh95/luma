#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
usage() {
    echo "Usage: mac/build.sh [--bundle [--development FINGERPRINT | --self-signed | --local-update | --developer-id TEAM]]" >&2
    exit 2
}
bundle=false
if [[ ${1:-} == --bundle ]]; then bundle=true; shift; fi
if (( $# )); then
    "$bundle" || usage
    case "$1" in
        --development|--developer-id) [[ $# == 2 ]] || usage ;;
        --self-signed|--local-update) [[ $# == 1 ]] || usage ;;
        *) usage ;;
    esac
    # Stop before compilation if the requested identity is unavailable.
    /usr/bin/python3 -B signing.py identity "$@" >/dev/null
fi
# Use the active Xcode macOS SDK even if this shell inherited a different SDK.
SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export SDKROOT
node_binary="$(node -p 'process.execPath')"
mkdir -p bin
stage="$(mktemp -d "$PWD/bin/build.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
app="$stage/Luma.app"
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources"
cp -X Launcher/Info.plist "$contents/Info.plist"
if [[ -f ../web/luma.icns ]]; then
    cp -X ../web/luma.icns "$resources/luma.icns"
    plutil -insert CFBundleIconFile -string luma.icns "$contents/Info.plist"
fi

compiler=(xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -O -parse-as-library
    -file-prefix-map "$(cd .. && pwd -P)=.")
"${compiler[@]}" ProviderKey.swift -o "$stage/luma-credentials"
"${compiler[@]}" Action/*.swift Launcher/ShareDisplay.swift -o "$stage/luma-action"
xcrun clang -target "$(uname -m)-apple-macos14.0" -O2 Peer/peer.c -o "$stage/luma-peer"
xcrun clang -target "$(uname -m)-apple-macos14.0" -fobjc-arc -O2 -c VirtualMonitor.m -o "$stage/VirtualMonitor.o"
"${compiler[@]}" -D LUMA_VIRTUAL_DISPLAY -import-objc-header VirtualMonitor.h \
    Launcher/*.swift "$stage/VirtualMonitor.o" -o "$contents/MacOS/Luma"
if [[ -f ../hub/Intelligence.swift && -d "$SDKROOT/System/Library/Frameworks/FoundationModels.framework" ]]; then
    "${compiler[@]}" Launcher/NoteTranscriber.swift Transcribe.swift -o "$stage/luma-transcribe"
    "${compiler[@]}" ../hub/Intelligence.swift -o "$stage/luma-intelligence"
fi

if "$bundle"; then
    [[ -f ../LICENSE && -s ../LICENSE && ! -L ../LICENSE ]] || {
        echo 'Missing or invalid Luma license.' >&2
        exit 1
    }
    cp -X ../LICENSE "$resources/Luma-LICENSE.txt"
    test -r ../hub/server.js && test -r ../web/index.html || {
        echo 'Build the hub and web assets before bundling.' >&2
        exit 1
    }
    # A linked installation may need libraries that cannot move with the bundle.
    runtime=""
    while IFS= read -r candidate; do
        [[ -x "$candidate" ]] || continue
        deps="$(otool -L "$candidate" | tail -n +2)"
        if grep -Eqv '^[[:space:]]+/(usr/lib/|System/)' <<< "$deps"; then continue; fi
        if "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0])>=26 ? 0:1)'; then
            candidate="$("$candidate" -p 'process.execPath')"
            node_license="$(dirname "$candidate")/../LICENSE"
            if [[ -s "$node_license" ]] && grep -Fq 'Copyright Node.js contributors' "$node_license"; then
                runtime="$candidate"
                break
            fi
        fi
    done < <(printf '%s\n' "${LUMA_NODE:-}"; type -ap node)
    if [[ -z "$runtime" ]]; then
        echo 'Set LUMA_NODE to bin/node in a standalone Node.js distribution with its LICENSE, version 26 or newer.' >&2
        exit 1
    fi
    node_binary="$runtime"
    cp -X "$node_binary" "$resources/node"
    "$resources/node" --version
    cp -X "$node_license" "$resources/Node-LICENSE.txt"

    # Stage runtime files explicitly. Never copy directory metadata, dotfiles,
    # certificates, persisted hub state, developer settings or local symlinks.
    mkdir -p "$resources/hub" "$resources/web" "$resources/mac/bin"
    for asset in ../hub/*.js ../hub/*.json ../web/*.js ../web/*.html ../web/*.css \
        ../web/favicon.png ../web/orb.png ../web/inter.woff2 ../web/inter-LICENSE.txt ../web/lucide-LICENSE.txt; do
        if [[ ! -f "$asset" || ! -s "$asset" || -L "$asset" ]]; then
            echo "Missing or invalid runtime asset: $asset" >&2
            exit 1
        fi
        cp -X "$asset" "$resources/${asset#../}"
    done
    cp -X "$stage"/luma-* "$resources/mac/bin/"
    cp -X self-update.sh "$resources/mac/"

    # Install from the locked production graph outside the app. Retain each
    # package's notices and omit build scripts, registry metadata and CLI links.
    mkdir "$stage/dependencies"
    cp -X ../package.json ../package-lock.json "$stage/dependencies/"
    (cd "$stage/dependencies" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --bin-links=false)
    # The optional package that is wanted is the direct line's library for this Mac. It stays as npm publishes it,
    # and Luma loads it only with the SHA-256 that hub/direct-library.js pins. The canvas bindings of pdfjs are left out.
    rm -rf "$stage/dependencies/node_modules/@napi-rs"
    library_arch=$(uname -m | sed s/x86_64/x64/)
    library="$stage/dependencies/node_modules/@node-datachannel/darwin-$library_arch/node_datachannel.node"
    library_hash=$(shasum -a 256 "$library" | cut -d' ' -f1)
    grep -q "$library_arch: '$library_hash'" ../hub/direct-library.js || {
        echo 'The direct line library is missing or is not the pinned one.' >&2
        exit 1
    }
    mv "$stage/dependencies/node_modules" "$resources/node_modules"
    # PDF previews run in the local browser. Omit the Node canvas bindings,
    # maps, examples and auxiliary distributions.
    pdf="$resources/node_modules/pdfjs-dist"
    mv "$pdf" "$stage/pdfjs-dist"
    mkdir -p "$pdf/build"
    cp -X "$stage/pdfjs-dist/LICENSE" "$pdf/"
    cp -X "$stage/pdfjs-dist/build/"{pdf.min.mjs,pdf.worker.min.mjs} "$pdf/build/"
    if [[ -f "$resources/node_modules/.package-lock.json" ]]; then
        rm "$resources/node_modules/.package-lock.json"
    fi
    printf '%s\n' '{"private":true,"type":"module"}' > "$resources/package.json"
else
    printf '%s\n' "$node_binary" > "$resources/node-path"
fi
plutil -lint "$contents/Info.plist"
if (( $# )); then
    /usr/bin/python3 -B signing.py sign "$app" "$@"
else
    echo "Ad hoc build. macOS may require fresh permissions after an update." >&2
    if [[ -e "$resources/node" ]]; then
        codesign --force --sign - --timestamp=none --options runtime --identifier node --entitlements Launcher/Node.entitlements "$resources/node"
    fi
    codesign --force --sign - --timestamp=none --entitlements Launcher/Luma.entitlements "$app"
fi
codesign --verify --deep --strict "$app"
# One binary alone may load a library that carries no signature of ours or Apple's: Luma's Node, for the direct line.
while IFS= read -r -d '' binary; do
    rights=$(codesign --display --entitlements - --xml "$binary" 2>/dev/null || true)
    if [[ "$rights" == *allow-dyld-environment-variables* ]] ||
        [[ "$rights" == *disable-library-validation* && "$binary" != "$resources/node" ]]; then
        echo "A binary has an entitlement it must not have: $binary" >&2
        exit 1
    fi
done < <(find "$app" -type f -perm +111 -print0)
for helper in "$stage"/luma-*; do mv -f "$helper" bin/; done
if [[ -e bin/Luma.app ]]; then mv bin/Luma.app "$stage/previous.app"; fi
mv "$app" bin/Luma.app
echo "Built $PWD/bin/Luma.app"
