#!/bin/bash
# The private install page hosts only the Mac and Windows ZIPs.
set -euo pipefail
cd "$(dirname "$0")/../releases"
home="${LUMA_HOME:-$HOME/Library/Application Support/Luma}"
destination="$home/Installers"
items=(Luma-macOS-arm64.zip Luma-Windows-x64.zip)
umask 077
test -f SHA256SUMS
test ! -L SHA256SUMS
test ! -L "$destination"
mkdir -p "$destination"
stage="$(mktemp -d "$destination/.update.XXXXXXXX")"
cleanup() {
  for item in "${items[@]}"; do rm -f "$stage/$item"; done
  rmdir "$stage"
}
trap cleanup EXIT

# Check both copies before replacing either one. Never modify unrelated files.
for item in "${items[@]}"; do
  test -f "$item"
  test ! -L "$item"
  test ! -L "$destination/$item"
  test ! -e "$destination/$item" || test -f "$destination/$item"
  expected="$(awk -v name="$item" '$2==name {print $1}' SHA256SUMS)"
  test "${#expected}" = 64
  cp "$item" "$stage/$item"
  actual="$(shasum -a 256 "$stage/$item" | awk '{print $1}')"
  test "$actual" = "$expected"
done
for item in "${items[@]}"; do
  mv "$stage/$item" "$destination/$item"
  echo "Staged $item"
done
echo 'Installers verified. Web access is controlled separately in Machine pool.'
