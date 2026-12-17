#!/usr/bin/env bash
# Offline Android build. Uses only the JDK and standard Google SDK components.
set -euo pipefail
cd "$(dirname "$0")"
studio="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
if [[ -z "${JAVA_HOME:-}" && -x "$studio/bin/java" ]]; then export JAVA_HOME="$studio"; fi
if [[ -n "${JAVA_HOME:-}" ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
tools="$sdk/build-tools/${BUILD_TOOLS:-35.0.0}"
platform="$sdk/platforms/android-35/android.jar"
if [[ ! -x "$tools/aapt2" || ! -f "$platform" ]]; then
  echo "Set ANDROID_HOME to an SDK with Platform 35 and Build Tools 35.0.0." >&2; exit 1
fi
mkdir -p build
tmp=$(mktemp -d "$PWD/build/assemble.XXXXXXXX")
trap 'rm -r "$tmp"' EXIT
mkdir -p "$tmp"/{generated,classes,dex}
"$tools/aapt2" compile --dir res -o "$tmp/resources.zip"
"$tools/aapt2" link -I "$platform" --manifest AndroidManifest.xml \
  --java "$tmp/generated" -o "$tmp/app.apk" "$tmp/resources.zip"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$platform" \
  -classpath "$tools/core-lambda-stubs.jar" -d "$tmp/classes" src/app/luma/*.java offline/app/luma/*.java "$tmp/generated"/app/luma/R.java
if [[ "${LUMA_LINT:-0}" = "1" ]]; then
  "$sdk/cmdline-tools/latest/bin/lint" --quiet --offline --exitcode --classpath "$tmp/classes" --text stdout .
fi
jar cf "$tmp/code.jar" -C "$tmp/classes" .
"$tools/d8" --min-api 26 --lib "$platform" --output "$tmp/dex" "$tmp/code.jar"
# Match aapt2's fixed date and keep local filesystem ownership out of the APK.
(
  cd "$tmp/dex"
  export TZ=UTC
  touch -t 198001010000.00 classes.dex
  zip -X -q -0 "../app.apk" classes.dex
)
"$tools/zipalign" -f -p 4 "$tmp/app.apk" "$tmp/aligned.apk"
# Local development signing only. Retain this file for upgrades between builds.
key=build/local-debug.jks
if [[ ! -s "$key" ]]; then
  (umask 077; keytool -genkeypair -keystore "$key" -alias debug -keyalg RSA \
    -keysize 2048 -validity 3650 -storepass android -keypass android -dname "CN=Luma Local Debug")
fi
"$tools/apksigner" sign --ks "$key" --ks-pass pass:android --ks-key-alias debug \
  --out "$tmp/Luma-debug.apk" "$tmp/aligned.apk"
"$tools/apksigner" verify "$tmp/Luma-debug.apk"
mv "$tmp/Luma-debug.apk" build/Luma-debug.apk
echo "Built and signature verified: $PWD/build/Luma-debug.apk"
