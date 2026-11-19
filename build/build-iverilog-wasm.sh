#!/usr/bin/env bash
# Reproducible build of Icarus Verilog (ivlpp, ivl, vvp) to WebAssembly.
# One set of .wasm files runs in the browser (module Web Worker) and in Node (CI),
# so designs are verified with the exact engine users run.
#
# This is the corresponding-source build recipe for the GPL engine served by the
# site. Icarus Verilog is GPL-2.0-or-later; see ../NOTICE and ../LICENSE.
#
# Needs: Linux or WSL, git, autoconf, bison, flex, gperf, make, a native C/C++
# compiler (for build-time helpers), and emsdk 6.0.6.
# Usage: build-iverilog-wasm.sh <out-dir>
set -euo pipefail

IVL_REPO=https://github.com/steveicarus/iverilog
# Upstream master, 2026-08-10. The port patch applies cleanly here; on the v13_0
# release tag it conflicts in 5 files.
IVL_COMMIT=1d2aa1b6fa0add7723c99d624a9df01d3dec9282
EMSDK_VERSION=6.0.6
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WORK=${WORK:-$PWD/.work/iverilog}
OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")
EMSDK=${EMSDK:-$HOME/emsdk}
GPREFIX=${GPREFIX:-$HOME/.local}

export PATH="$GPREFIX/usr/bin:$PATH"        # gperf installed or unpacked without sudo
if [ ! -f "$EMSDK/emsdk_env.sh" ]; then
  echo "emsdk not found at $EMSDK (set EMSDK to its directory)" >&2
  exit 1
fi
# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
emcc --version | head -n1
if ! emcc --version | head -n1 | grep -qF " $EMSDK_VERSION "; then
  echo "expected emsdk $EMSDK_VERSION (set EMSDK to that install); a different" >&2
  echo "compiler version will not reproduce the published hashes" >&2
  [ "${ALLOW_EMSDK_MISMATCH:-0}" = 1 ] || exit 1
fi

mkdir -p "$WORK" && cd "$WORK"
[ -d iverilog ] || git clone -q "$IVL_REPO" iverilog
cd iverilog
git checkout -q -f "$IVL_COMMIT"
git clean -qfdx
git apply "$HERE/patches/iverilog-wasm-port.patch"
# The port targets Node only. Build for browser main thread, Web Workers and Node.
grep -rl --include=Makefile.in -e '-sENVIRONMENT=node' . | xargs sed -i 's/-sENVIRONMENT=node/-sENVIRONMENT=web,worker,node/'
grep -rq --include=Makefile.in -e '-sENVIRONMENT=node ' . && { echo "ENVIRONMENT rewrite failed" >&2; exit 1; }

autoconf --force
mkdir -p build && cd build
STRIP=emstrip emconfigure ../configure --enable-wasm \
  --host=wasm32-unknown-emscripten --build="$(sh ../config.guess)" >/dev/null
printf '#define VERSION_TAG "%s"\n' "$IVL_COMMIT" > version_tag.h
emmake make -j"$(nproc)" wasm-runtime WASM_MODE=release >/dev/null

mkdir -p "$OUT"
install -m 0644 ivlpp/ivlpp.mjs ivlpp/ivlpp.wasm ivl.mjs ivl.wasm vvp/vvp.mjs vvp/vvp.wasm "$OUT/"
cat > "$OUT/BUILD-INFO.txt" <<INFO
icarus_repo=$IVL_REPO
icarus_commit=$IVL_COMMIT
emscripten=$(emcc --version | head -n1)
patch_sha256=$(sha256sum "$HERE/patches/iverilog-wasm-port.patch" | cut -d' ' -f1)
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
INFO
ls -la "$OUT"
