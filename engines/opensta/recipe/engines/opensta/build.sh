#!/usr/bin/env bash
# Reproducible build of the OpenSTA engine (E13): OpenSTA 3.2.0 with its own Tcl 8.6.18 interpreter in WebAssembly, as
# one WASI _start module, metered at build time for the E4 runner (lib/opensta/runner.mjs). docs: problem-bank
# .beta-status/e13.md (trial) and engines/opensta/README.md.
#
# 1. Fetch the pinned sources by git commit (each checked against its pinned tree hash): Tcl core-8-6-18 (with E9's
#    tcl-lp64.patch), CUDD 3.0.0 and OpenSTA. Build libtcl8.6.a (E9's switches), Tcl's bundled zlib gz* files (OpenSTA
#    includes zlib.h; libtcl already holds inflate and deflate), libcudd.a and OpenSTA's two libraries with
#    Emscripten 6.0.6 and -fwasm-exceptions (OpenSTA reports errors by C++ exception), then link the driver
#    (src/e13main.cc), the name-lookup stubs (src/netstubs.c) and Tcl's init.tcl, embedded (embed.mjs): opensta.wasm.
# 2. Meter it: meter.mjs writes the E4 meter's text with exception handling (meterText's `exceptions`) with the pinned
#    wabt.js, the pinned native wat2wasm assembles it, and wasm-validate checks the result and the input with E4's
#    feature set plus exceptions: opensta.metered.wasm.
# 3. Write BUILD-INFO.txt.
#
# OpenSTA's parsers and Tcl bindings are generated at build time by flex, bison and SWIG, and it needs Eigen's headers,
# so the build checks their versions (the ones the pinned bytes were built with) before it starts.
#
# Needs: Linux, git, curl, tar, patch, make, cmake 3.28, flex 2.6.4, bison 3.8.2, SWIG 4.2.0, Eigen 3.4.0 headers
# (Ubuntu 24.04: apt install cmake flex bison swig libeigen3-dev), Node 22+ and emsdk 6.0.6 in $EMSDK (default
# ~/emsdk).
# Usage: bash engines/opensta/build.sh <out-dir>     (WORK=<dir> to choose the work folder; default /tmp/pb-opensta-build)
#   To update the engine: bash engines/opensta/build.sh engines/opensta/dist, then pin both module digests in
#   engines.yaml (opensta.sha256, opensta.build_sha256) and the metered one in lib/opensta/pin.mjs.
set -euo pipefail

TCL_GIT=https://github.com/tcltk/tcl
TCL_COMMIT=a41461296ca77d5f558703d6efd6694232141520      # tag core-8-6-18
TCL_TREE=7284198af1755343d0adafa9543a4201089831be
CUDD_GIT=https://github.com/cuddorg/cudd
CUDD_COMMIT=f54f533303640afd5dbe47a05ebeabb3066f2a25     # 3.0.0
CUDD_TREE=842ede7c817bc33e9cc63e3a53b2269365a6d7fa
OPENSTA_GIT=https://github.com/parallaxsw/OpenSTA
OPENSTA_COMMIT=499e6e723c6a9aa341673a36d619104fa6822b23  # 3.2.0, the commit E10's native cross-check uses
OPENSTA_TREE=dae8970d0d7d5b3dcc355524f4239096b7b2096b
WABT_URL=https://github.com/WebAssembly/wabt/releases/download/1.0.37/wabt-1.0.37-ubuntu-20.04.tar.gz
WABT_SHA256=cfc675dc9b663d9adc8c75d982c1ba29f661448a2e026a67e71fe3f76a3e09f3
WABTJS_URL=https://registry.npmjs.org/wabt/-/wabt-1.0.39.tgz
WABTJS_SHA256=a10d4f4b15b91de8ab2ccb4700ef12185736f0bc96ee809e53ab17f7ea743fd2
EMSDK_VERSION=6.0.6

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")
WORK=$(realpath -m "${WORK:-/tmp/pb-opensta-build}")

need() { # tool, the version line it prints, as the pinned bytes were built with
  local v; v=$("$1" --version 2>/dev/null; "$1" -version 2>/dev/null || true)
  grep -qF "$2" <<< "$v" || { echo "$1 $2 is required (the pinned bytes were built with it)" >&2; exit 1; }
}
need cmake 'cmake version 3.28'
need flex 'flex 2.6.4'
need bison 'bison (GNU Bison) 3.8.2'
need swig 'SWIG Version 4.2.0'
EIGEN=/usr/share/eigen3/cmake
grep -q 'set(PACKAGE_VERSION "3.4.0")' "$EIGEN/Eigen3ConfigVersion.cmake" 2>/dev/null || { echo "Eigen 3.4.0 headers are required" >&2; exit 1; }

fetch() { # url sha256 file: downloaded beside it and renamed into place, so a parallel run never reads half a file
  if [ ! -f "$3" ] || ! echo "$2  $3" | sha256sum -c --quiet - 2>/dev/null; then
    curl -sSL -o "$3.$$" "$1" && mv -f "$3.$$" "$3"
  fi
  echo "$2  $3" | sha256sum -c --quiet -
}
checkout() { # url commit tree dir: exactly that commit, its tree checked, without history
  git init -q "$4"
  git -C "$4" fetch -q --depth 1 "$1" "$2"
  git -C "$4" -c advice.detachedHead=false checkout -q FETCH_HEAD
  [ "$(git -C "$4" rev-parse HEAD)" = "$2" ] && [ "$(git -C "$4" rev-parse 'HEAD^{tree}')" = "$3" ] \
    || { echo "$1 at $2 is not the pinned tree" >&2; exit 1; }
}

source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
emcc --version | head -n1 | grep -q " $EMSDK_VERSION " || { echo "Emscripten $EMSDK_VERSION is required" >&2; exit 1; }

mkdir -p "$WORK/downloads" "$OUT"
fetch "$WABT_URL" "$WABT_SHA256" "$WORK/downloads/wabt-1.0.37.tar.gz"
fetch "$WABTJS_URL" "$WABTJS_SHA256" "$WORK/downloads/wabt-js-1.0.39.tgz"

# A fresh tree for every run, its own folder, removed after a good run and kept after a failed one.
B=$(mktemp -d "$WORK/build.XXXXXX")
mkdir -p "$B/wabt-js"; cd "$B"
# The compiler sees absolute paths (CMake): map the random build folder away so the bytes never depend on it.
export EMCC_CFLAGS="-ffile-prefix-map=$B=."
tar xzf "$WORK/downloads/wabt-1.0.37.tar.gz"
tar xzf "$WORK/downloads/wabt-js-1.0.39.tgz" -C wabt-js
checkout "$TCL_GIT" "$TCL_COMMIT" "$TCL_TREE" tcl-core-8-6-18
checkout "$CUDD_GIT" "$CUDD_COMMIT" "$CUDD_TREE" cudd
checkout "$OPENSTA_GIT" "$OPENSTA_COMMIT" "$OPENSTA_TREE" opensta
(cd tcl-core-8-6-18 && patch -p1 -s < "$HERE/../tcl/tcl-lp64.patch")
J=$(nproc)

# Tcl: E9's configuration (engines/tcl/build.sh).
mkdir build-tcl; cd build-tcl
emconfigure ../tcl-core-8-6-18/unix/configure --disable-threads --disable-shared --disable-load --disable-symbols \
  --enable-langinfo=no --prefix=/tcl > configure.log 2>&1
emmake make -j"$J" libtcl8.6.a > make.log 2>&1
cd "$B"

# zlib's gz* files from Tcl's bundled zlib 1.3.2.
mkdir zgz
Z=tcl-core-8-6-18/compat/zlib
for f in gzclose gzlib gzread gzwrite; do emcc -O2 -DHAVE_UNISTD_H -I$Z -c $Z/$f.c -o zgz/$f.o; done
emar rcs zgz/libzgz.a zgz/gz*.o

# CUDD 3.0.0, static. A checkout gives every file the same time, so make would try to rerun automake: date the
# generated files after their sources.
(cd cudd && find . -path ./.git -prune -o -type f -exec touch -d '2000-01-01' {} + && touch -d '2000-01-02' aclocal.m4 \
  && touch -d '2000-01-03' configure Makefile.in config.h.in && emconfigure ./configure --prefix="$B/cudd-inst" CFLAGS=-O2 CXXFLAGS=-O2 > configure.log 2>&1 \
  && emmake make -j"$J" > make.log 2>&1 && emmake make install > install.log 2>&1)

# OpenSTA: its libraries only (the sta executable is replaced by the driver). FlexLexer.h comes from the host's flex.
mkdir flexinc build-opensta
cp /usr/include/FlexLexer.h flexinc/
cd build-opensta
FLAGS="-fwasm-exceptions -I$B/$Z"
emcmake cmake ../opensta -DCMAKE_BUILD_TYPE=Release "-DCMAKE_CXX_FLAGS=$FLAGS" "-DCMAKE_C_FLAGS=$FLAGS" \
  -DCUDD_LIB="$B/cudd-inst/lib/libcudd.a" -DCUDD_INCLUDE="$B/cudd-inst/include" \
  -DTCL_LIBRARY="$B/build-tcl/libtcl8.6.a" -DTCL_INCLUDE_PATH="$B/tcl-core-8-6-18/generic" \
  -DTCL_HEADER="$B/tcl-core-8-6-18/generic/tcl.h" -DEigen3_DIR="$EIGEN" -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH \
  -DFLEX_INCLUDE_DIR="$B/flexinc" -DZLIB_LIBRARY="$B/zgz/libzgz.a" -DZLIB_INCLUDE_DIR="$B/$Z" \
  -DCMAKE_CROSSCOMPILING_EMULATOR="$(command -v node)" > cmake.log 2>&1
emmake make -j"$J" OpenSTA sta_swig > make.log 2>&1
cd "$B"

# The driver.
node "$HERE/embed.mjs" tcl-core-8-6-18/library/init.tcl init_tcl.c
cp "$HERE/src/e13main.cc" "$HERE/src/netstubs.c" .
emcc -O2 -c init_tcl.c -o init_tcl.o
emcc -O2 -c netstubs.c -o netstubs.o
O=opensta S=build-opensta
em++ -O2 -std=c++20 -fwasm-exceptions -I$O/include -I$O/include/sta -I$O -I$S/include/sta -I$S/include \
  -Itcl-core-8-6-18/generic -I$Z e13main.cc init_tcl.o netstubs.o $S/sta_swig.a $S/libOpenSTA.a \
  cudd-inst/lib/libcudd.a build-tcl/libtcl8.6.a zgz/libzgz.a -o opensta.wasm \
  -sSTANDALONE_WASM -sPURE_WASI -sWASMFS -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=16MB -sMAXIMUM_MEMORY=64MB \
  -sSTACK_SIZE=8MB -Wl,--stack-first -Wl,--export=__stack_pointer

# E4's features (lib/opensta/runner.mjs meterFeatures) plus exception handling.
W="$B/wabt-1.0.37/bin"
WABT_JS="$B/wabt-js/package" node "$HERE/meter.mjs" opensta.wasm opensta.metered.wat
"$W/wat2wasm" --enable-exceptions opensta.metered.wat -o opensta.metered.wasm
"$W/wasm-validate" --enable-exceptions --disable-simd --disable-multi-value opensta.wasm
"$W/wasm-validate" --enable-exceptions --disable-simd --disable-multi-value opensta.metered.wasm
sha256sum opensta.wasm opensta.metered.wasm opensta.metered.wat

cp opensta.wasm opensta.metered.wasm "$OUT/"
{
  echo "tcl=$TCL_GIT $TCL_COMMIT tree $TCL_TREE"
  echo "tcl_patch_sha256=$(sha256sum "$HERE/../tcl/tcl-lp64.patch" | cut -d' ' -f1)"
  echo "cudd=$CUDD_GIT $CUDD_COMMIT tree $CUDD_TREE"
  echo "opensta=$OPENSTA_GIT $OPENSTA_COMMIT tree $OPENSTA_TREE"
  echo "emscripten=$(emcc --version | head -n1)"
  echo "generators=$(flex --version | head -n1); $(bison --version | head -n1); $(swig -version | grep Version); cmake $(cmake --version | head -n1 | cut -d' ' -f3); eigen 3.4.0"
  echo "wabt_url=$WABT_URL"
  echo "wabt_sha256=$WABT_SHA256"
  echo "wabt_js_url=$WABTJS_URL"
  echo "wabt_js_sha256=$WABTJS_SHA256"
  echo "metered_text_sha256=$(sha256sum opensta.metered.wat | cut -d' ' -f1)"
} > "$OUT/BUILD-INFO.txt"
cd /; rm -rf "$B"
echo "wrote $OUT/opensta.wasm, opensta.metered.wasm and BUILD-INFO.txt"
