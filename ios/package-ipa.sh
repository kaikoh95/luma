#!/bin/bash
# Build for physical iPhones only. No connected phone, account or signing key
# is used by the default mode. See README.md before choosing local signing.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mode=unsigned
release=no
updates=no
while [[ $# -gt 0 ]]; do
    case "$1" in
        --signed-local) mode=signed ;;
        --release) release=yes ;;
        --allow-provisioning-updates) updates=yes ;;
        -h|--help)
            echo 'Usage: ./package-ipa.sh [--release | --signed-local [--allow-provisioning-updates]]'
            exit 0 ;;
        *) echo 'Unknown argument. Run ./package-ipa.sh --help.' >&2; exit 2 ;;
    esac
    shift
done
if [[ "$mode" == signed && "$release" == yes ]]; then
    echo 'Signed builds are private and cannot be placed in releases.' >&2; exit 2
fi
if [[ "$mode" != signed && "$updates" == yes ]]; then
    echo 'Provisioning changes require an explicit signed local build.' >&2; exit 2
fi
if [[ -L .build || "$(pwd -P)/" == */releases/* ]]; then
    echo 'Use a private project folder and an ordinary .build directory.' >&2; exit 2
fi
mkdir -p .build
work=$(mktemp -d "$PWD/.build/ipa-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export COPYFILE_DISABLE=1
unset XCODE_XCCONFIG_FILE
build=(-quiet -parallelizeTargets -project Luma.xcodeproj -target Luma -sdk iphoneos -configuration Release
       "SYMROOT=$work/products" "OBJROOT=$work/objects" ARCHS=arm64 SUPPORTED_PLATFORMS=iphoneos
       DEBUG_INFORMATION_FORMAT= GCC_GENERATE_DEBUGGING_SYMBOLS=NO ENABLE_TESTABILITY=NO
       COMPRESS_PNG_FILES=NO SWIFT_SERIALIZE_DEBUGGING_OPTIONS=NO
       "OTHER_SWIFT_FLAGS=\$(inherited) -file-prefix-map \"$PWD=.\" -debug-prefix-map \"$PWD=.\"")
if [[ "$mode" == unsigned ]]; then
    # The standalone PNG path works on a machine without the runtimes actool
    # normally uses to thin an asset catalog. Only this unsigned build is edited.
    build+=(SDK_STAT_CACHE_ENABLE=NO CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY=
            EXCLUDED_SOURCE_FILE_NAMES=Assets.xcassets ASSETCATALOG_COMPILER_APPICON_NAME=
            ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME=)
else
    # Keep both bundle IDs, teams and provisioning selections as configured in Xcode.
    build+=(CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES)
    if [[ -n "${LUMA_DEVELOPMENT_TEAM:-}" ]]; then
        if [[ ! "$LUMA_DEVELOPMENT_TEAM" =~ ^[A-Z0-9]{10}$ ]]; then
            echo 'Check your Apple team identifier.' >&2
            exit 2
        fi
        build+=("DEVELOPMENT_TEAM=$LUMA_DEVELOPMENT_TEAM")
    fi
    if [[ "$updates" == yes ]]; then build+=(-allowProvisioningUpdates); fi
fi
echo "Building $mode iPhone Release app and widget…"
xcodebuild "${build[@]}" build
/usr/bin/python3 -B Tools/Package.py "$work/products/Release-iphoneos/Luma.app" "$mode" "$release"
