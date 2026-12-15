#!/bin/bash
# Reproduce the Windows x64 package on an Apple Silicon Mac without installing a system SDK.
set -euo pipefail
cd "$(dirname "$0")"
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --test ) ]]; then
    echo "Usage: ./build-mac.sh [--test]" >&2
    exit 2
fi
[[ -f ../LICENSE && -s ../LICENSE && ! -L ../LICENSE ]] || { echo 'Missing or invalid Luma license.' >&2; exit 1; }
for path in build build/dotnet build/release build/release/Luma-LICENSE.txt build/sdk.tar.gz build/.publish.lock; do
    if [[ -L "$path" ]]; then echo "Expected a local build path: $path" >&2; exit 1; fi
done
mkdir -p build/dotnet
exec 9>>build/.publish.lock
lockf -t 0 9 || { echo "A Windows build is already running." >&2; exit 1; }
verify_sdk_archive() {
    local digest="4930fde3d05c805ea811953d18fdad639dc5b06d865a24a5cbfa19552ec136b5cd30795d73c9cac5df4ec7e3f8c9236df154d2edb3ee3adbee0156f674cf4543"
    printf '%s  build/sdk.tar.gz\n' "$digest" | shasum -a 512 -c -
}
if [[ ! -x build/dotnet/dotnet ]]; then
    sdk="https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-osx-arm64.tar.gz"
    curl -fsSL --retry 2 "$sdk" -o build/sdk.tar.gz
    verify_sdk_archive
    tar -xzf build/sdk.tar.gz -C build/dotnet
fi
. ./local-sdk.sh
# Only this shell owns the publish lock. The compiler server can live longer
# than the build and would otherwise keep the next build waiting.
dotnet publish Luma.Windows.csproj -c Release -o build/release 9>&-
if [[ ${1:-} == --test ]]; then
    node tests/smoke.mjs 9>&-
fi
cp build/packages/microsoft.windowsdesktop.app.runtime.win-x64/10.0.16/LICENSE build/release/Desktop-LICENSE.txt
cp build/packages/microsoft.netcore.app.runtime.win-x64/10.0.16/LICENSE.TXT build/release/Runtime-LICENSE.txt
cp build/packages/microsoft.netcore.app.runtime.win-x64/10.0.16/THIRD-PARTY-NOTICES.TXT build/release/Third-party-notices.txt
cp README.md build/release/
cp -X ../LICENSE build/release/Luma-LICENSE.txt
(
    cd build/release
    files=(Luma.exe README.md Luma-LICENSE.txt Desktop-LICENSE.txt Runtime-LICENSE.txt Third-party-notices.txt)
    for file in "${files[@]}"; do
        [[ -f "$file" && -s "$file" && ! -L "$file" ]] || { echo "Invalid release input: $file" >&2; exit 1; }
    done
    next=../.Luma-Windows-x64.next.zip
    final=../Luma-Windows-x64.zip
    for path in "$next" "$final"; do
        [[ ! -L "$path" && ( ! -e "$path" || -f "$path" ) ]] || exit 1
    done
    # zip updates in place by default, retaining removed entries. Stream a
    # fresh archive instead and keep the previous ZIP until all checks pass.
    trap 'rm -f -- "$next"' EXIT
    rm -f -- "$next"
    set -o noclobber
    zip -X -q -9 -MM - "${files[@]}" > "$next"
    unzip -tqq "$next"
    mv -f "$next" "$final"
)
shasum -a 256 build/release/Luma.exe
# Older successful bootstraps left the same archive beside the installed SDK.
if [[ -f build/sdk.tar.gz && ! -L build/sdk.tar.gz ]] && verify_sdk_archive >/dev/null 2>&1; then
    rm -f -- build/sdk.tar.gz
fi
