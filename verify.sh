#!/usr/bin/env bash
# Rebuild the pinned Icarus Verilog WASM engine and check it byte-for-byte against
# expected.sha256, the hashes of the files the site serves.
#
#   ./verify.sh                  rebuild into ./build/out, then compare
#   ./verify.sh --compare DIR    compare an existing dist directory (no rebuild)
#   ./verify.sh --check-patch    only check the port patch hash
#
# A full rebuild downloads emsdk and Icarus and compiles three emscripten targets;
# budget 15-30 minutes on 8 cores (see README).
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PATCH_SHA256=7ec42204beae0926d51a6ba2a9091a2b8a35d9cec9159f3d41d0e6d6bf3a109b
OUT=${OUT:-$HERE/build/out}
EMSDK_VERSION=6.0.6

check_patch() {
  local got
  got=$(sha256sum "$HERE/build/patches/iverilog-wasm-port.patch" | cut -d' ' -f1)
  if [ "$got" != "$PATCH_SHA256" ]; then
    echo "port patch: SHA-256 $got, expected $PATCH_SHA256" >&2
    return 1
  fi
  echo "port patch OK ($got)"
}

compare() {
  local dir=$1
  if [ ! -d "$dir" ]; then
    echo "no such directory: $dir" >&2
    return 1
  fi
  # expected.sha256 lists plain file names, so run the check inside the directory.
  (cd "$dir" && sha256sum -c "$HERE/expected.sha256")
}

case "${1:-}" in
  --check-patch)
    check_patch
    ;;
  --compare)
    [ -n "${2:-}" ] || { echo "usage: $0 --compare <dir>" >&2; exit 2; }
    check_patch
    compare "$2"
    ;;
  "")
    check_patch
    if ! command -v emcc >/dev/null 2>&1; then
      echo "emcc is not on PATH; install emsdk $EMSDK_VERSION and source emsdk_env.sh" >&2
      exit 1
    fi
    WORK=${WORK:-$HERE/build/.work} "$HERE/build/build-iverilog-wasm.sh" "$OUT"
    compare "$OUT"
    echo
    echo "All six files match the hashes the site serves."
    ;;
  *)
    echo "usage: $0 [--compare <dir> | --check-patch]" >&2
    exit 2
    ;;
esac
