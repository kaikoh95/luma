#!/bin/bash
# Builds the helper that tells the hub who is on the other end of its socket: linux/bin/luma-peer.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p bin
cc -O2 -Wall -Wextra peer.c -o bin/luma-peer
