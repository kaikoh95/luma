#!/bin/bash
# Reproduce the Windows x64 package on an Apple Silicon Mac without installing a system SDK.
set -euo pipefail
cd "$(dirname "$0")"
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --test ) ]]; then
    echo "Usage: ./build-mac.sh [--test]" >&2
    exit 2
fi
mkdir -p build/dotnet
if [[ ! -x build/dotnet/dotnet ]]; then
    sdk="https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-osx-arm64.tar.gz"
    digest="4930fde3d05c805ea811953d18fdad639dc5b06d865a24a5cbfa19552ec136b5cd30795d73c9cac5df4ec7e3f8c9236df154d2edb3ee3adbee0156f674cf4543"
    curl -fsSL --retry 2 "$sdk" -o build/sdk.tar.gz
    printf '%s  build/sdk.tar.gz\n' "$digest" | shasum -a 512 -c -
    tar -xzf build/sdk.tar.gz -C build/dotnet
fi
. ./local-sdk.sh
dotnet publish Luma.Windows.csproj -c Release -o build/release
if [[ ${1:-} == --test ]]; then
    node tests/smoke.mjs
fi
cp build/packages/microsoft.windowsdesktop.app.runtime.win-x64/10.0.16/LICENSE build/release/Desktop-LICENSE.txt
cp build/packages/microsoft.netcore.app.runtime.win-x64/10.0.16/LICENSE.TXT build/release/Runtime-LICENSE.txt
cp build/packages/microsoft.netcore.app.runtime.win-x64/10.0.16/THIRD-PARTY-NOTICES.TXT build/release/Third-party-notices.txt
cp README.md build/release/
(cd build/release && zip -X -q -9 ../Luma-Windows-x64.zip Luma.exe README.md *.txt)
shasum -a 256 build/release/Luma.exe
