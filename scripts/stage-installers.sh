#!/bin/bash
# Publish exactly the hashed Luma development builds to the local hub's private install page.
set -euo pipefail
cd "$(dirname "$0")/../releases"
home="${LUMA_HOME:-$HOME/Library/Application Support/Luma}"
destination="$home/Installers"
umask 077
mkdir -p "$destination"
for item in Luma-macOS-arm64.zip Luma-iOS-source.zip Luma-Android-debug.apk Luma-Windows-x64.zip; do
  test -f "$item" && test ! -L "$item"
  expected="$(awk -v name="$item" '$2==name {print $1}' SHA256SUMS)"
  test "${#expected}" = 64
  stage="$(mktemp "$destination/.update.XXXXXXXX")"
  trap 'unlink "$stage"' EXIT
  cp "$item" "$stage"
  actual="$(shasum -a 256 "$stage" | awk '{print $1}')"
  test "$actual" = "$expected"
  mv "$stage" "$destination/$item"
  trap - EXIT
  echo "Staged $item"
done
echo 'Installers verified. Web access is controlled separately in Accounts.'
