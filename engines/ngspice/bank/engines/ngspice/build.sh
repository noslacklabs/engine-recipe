#!/usr/bin/env bash
# Reproducible build of the ngspice engine (E12): ngspice 47 in WebAssembly as a WASI _start module, metered at build
# time for the E4 runner (lib/cpp/runner.mjs). docs: problem-bank/.beta-status/e12-trial.md sections 1 and 6.
#
# 1. Fetch the pinned ngspice tarball, apply ngspice-wasm.patch, configure (no XSPICE, OSDI, KLU, readline, FFTW,
#    OpenMP or X) and build the static libraries with Emscripten; compile ngspice's main.c as ngspice_main and link it
#    with the driver (src/ngdriver.c: batch mode on stdin) and the syscall stubs (src/stubs.c): ngspice.wasm.
# 2. Meter it: meter.mjs writes the E4 meter's text with the pinned wabt.js, native wat2wasm assembles it, and
#    wasm-validate checks the input and the result with E4's feature set: ngspice.metered.wasm.
# 3. Write BUILD-INFO.txt. Everything is fetched by digest, so the recipe runs from a bare checkout of its files.
#
# Toolchain: the bank's pin is emsdk 6.0.6 (Tcl, E9). This engine was first built where github.com was refused, so its
# pinned bytes come from Ubuntu 24.04's packages: emscripten 3.1.6~dfsg-7 (clang 15.0.7, binaryen 108) and
# wabt 1.0.34, each pinned by its package's SHA-256 in toolchain.lock. Moving to emsdk 6.0.6 is a re-pin
# (e12-trial.md section 9). The recipe refuses to build unless every locked package is installed at exactly its locked
# version with its files unchanged (dpkg --verify; only the docs and man pages a minimal image leaves out may be missing).
#   bash engines/ngspice/build.sh --fetch-toolchain <dir>      fetches the locked packages and checks their digests
#   sudo apt-get install <dir>/*.deb make patch curl          (Ubuntu 24.04 amd64; Node 22+ for meter.mjs)
# Usage: bash engines/ngspice/build.sh <out-dir>     (WORK=<dir> to choose the work folder; default /tmp/pb-ngspice-build)
#   To update the engine: bash engines/ngspice/build.sh engines/ngspice/dist, then pin both module digests in
#   engines.yaml (ngspice.sha256, ngspice.build_sha256) and the metered one in lib/ngspice/pin.mjs.
set -euo pipefail

NGSPICE_URL=https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/47/ngspice-47.tar.gz
NGSPICE_SHA256=894e649651f1838a14095e5a5439e7d3aa63e87ede14d283173fda4fcdef675f
# wabt.js, the package-lock.json pin (sha512 integrity ba+dRL/75VQQ...): the meter reads and prints the module with it.
WABTJS_URL=https://registry.npmjs.org/wabt/-/wabt-1.0.39.tgz
WABTJS_SHA256=a10d4f4b15b91de8ab2ccb4700ef12185736f0bc96ee809e53ab17f7ea743fd2
EMSCRIPTEN_VERSION=3.1.6
CLANG_VERSION=15.0.7
BINARYEN_VERSION=108
WABT_VERSION=1.0.34
CONFIGURE_FLAGS="--disable-xspice --disable-osdi --disable-klu --with-readline=no --with-fftw3=no --disable-openmp
  --without-x --disable-debug --disable-shared --enable-static"
# E4's features (lib/cpp/runner.mjs meterFeatures): Emscripten 3.1.6 does not turn these on by itself.
CFLAGS="-O2 -mmutable-globals -msign-ext -mnontrapping-fptoint -mbulk-memory"
# ngspice prints its build date (configure reads SOURCE_DATE_EPOCH): the tarball's own date, so every build is the same.
export SOURCE_DATE_EPOCH=1786368417   # 2026-08-10 13:26:57 UTC

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ARCHIVE=http://archive.ubuntu.com/ubuntu/
locked() { grep -v '^#' "$HERE/toolchain.lock" | awk 'NF == 4'; }   # package version sha256 archive-path
if [ "${1:-}" = --fetch-toolchain ]; then
  DEBS=$(realpath -m "${2:?usage: $0 --fetch-toolchain <dir>}"); mkdir -p "$DEBS"
  locked | while read -r pkg ver sha path; do
    f="$DEBS/${path##*/}"
    [ -f "$f" ] && echo "$sha  $f" | sha256sum -c --quiet - 2>/dev/null && continue
    curl -sSfL -o "$f.$$" "$ARCHIVE$path" && mv -f "$f.$$" "$f"
    echo "$sha  $f" | sha256sum -c --quiet - || { echo "$pkg: digest does not match toolchain.lock" >&2; exit 1; }
  done
  echo "fetched the locked toolchain into $DEBS"; exit 0
fi
OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")
WORK=$(realpath -m "${WORK:-/tmp/pb-ngspice-build}")

fetch() { # url sha256 file: downloaded beside it and renamed into place, so a parallel run never reads half a file
  if [ ! -f "$3" ] || ! echo "$2  $3" | sha256sum -c --quiet - 2>/dev/null; then
    curl -sSL -o "$3.$$" "$1" && mv -f "$3.$$" "$3"
  fi
  echo "$2  $3" | sha256sum -c --quiet -
}
# npm run puts node_modules/.bin first, where wabt.js's own wat2wasm (1.0.39) would shadow the native 1.0.34.
PATH=$(printf '%s' "$PATH" | tr ':' '\n' | grep -v '/node_modules/\.bin$' | paste -sd: -)
need() { # what, actual line, expected version
  case "$2" in *"$3"*) ;; *) echo "$1 $3 is required (found: $2)" >&2; exit 1 ;; esac
}

locked | while read -r pkg ver sha path; do
  have=$(dpkg-query -W -f='${Version}' "$pkg" 2>/dev/null) || { echo "$pkg $ver is required (not installed)" >&2; exit 1; }
  [ "$have" = "$ver" ] || { echo "$pkg $ver is required (found $have)" >&2; exit 1; }
  changed=$(dpkg --verify "$pkg" 2>&1 | grep -vE '^missing +/usr/share/(doc|man|lintian)/' || true)
  [ -z "$changed" ] || { echo "$pkg: installed files differ from the package:" >&2; echo "$changed" >&2; exit 1; }
done
need Emscripten "$(emcc --version | head -n1)" " $EMSCRIPTEN_VERSION "
need clang "$(emcc -v 2>&1 | grep -m1 "clang version")" "clang version $CLANG_VERSION"
need binaryen "$(wasm-opt --version)" "version $BINARYEN_VERSION"
need wabt "$(wat2wasm --version)" "$WABT_VERSION"

mkdir -p "$WORK/downloads" "$OUT"
fetch "$NGSPICE_URL" "$NGSPICE_SHA256" "$WORK/downloads/ngspice-47.tar.gz"
fetch "$WABTJS_URL" "$WABTJS_SHA256" "$WORK/downloads/wabt-js-1.0.39.tgz"

# A fresh tree for every run, its own folder (so parallel runs never share one), in the layout the pinned bytes were
# built in (the compiler sees relative paths only). It is removed after a good run and kept after a failed one.
B=$(mktemp -d "$WORK/build.XXXXXX")
mkdir -p "$B/wabt-js"; cd "$B"
tar xzf "$WORK/downloads/ngspice-47.tar.gz"
tar xzf "$WORK/downloads/wabt-js-1.0.39.tgz" -C wabt-js
(cd ngspice-47 && patch -p1 -s < "$HERE/ngspice-wasm.patch")
mkdir build-wasm; cd build-wasm
# shellcheck disable=SC2086
CFLAGS="$CFLAGS" emconfigure ../ngspice-47/configure --host=wasm32-unknown-emscripten $CONFIGURE_FLAGS > configure.log 2>&1
emmake make -j"$(nproc)" > make.log 2>&1 || { tail -n 40 make.log >&2; exit 1; }

# The libraries ngspice's own link uses, in its order (src/Makefile ngspice_LDADD; libtool's .la is .libs/*.a).
cd src
LDADD=$(make -s -f Makefile -f - print-ldadd <<'EOF'
print-ldadd: ; @echo $(ngspice_LDADD)
EOF
)
LIBS=()
for item in $LDADD; do
  case "$item" in
    *.la) LIBS+=("$(dirname "$item")/.libs/$(basename "$item" .la).a") ;;
    *.lo) LIBS+=("${item%.lo}.o") ;;
    -*) ;;
    *) echo "unexpected ngspice_LDADD item $item" >&2; exit 1 ;;
  esac
done
cp "$HERE/src/ngdriver.c" "$HERE/src/stubs.c" .
# shellcheck disable=SC2086
emcc $CFLAGS -DHAVE_CONFIG_H -I. -I../../ngspice-47/src -I./include -I../../ngspice-47/src/include \
  -I../../ngspice-47/src/spicelib/devices -DSIMULATOR -Dmain=ngspice_main -c ../../ngspice-47/src/main.c -o ngspice-main.o
# shellcheck disable=SC2086
emcc $CFLAGS -c ngdriver.c -o ngdriver.o
# shellcheck disable=SC2086
emcc $CFLAGS -c stubs.c -o stubs.o
# shellcheck disable=SC2086
emcc $CFLAGS -o "$B/ngspice.wasm" ngdriver.o stubs.o ngspice-main.o ngspice-conf.o ngspice-ngspice.o \
  -Wl,--start-group "${LIBS[@]}" -Wl,--end-group -lm \
  -sSTANDALONE_WASM -sPURE_WASI -sWASM_BIGINT -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=16MB -sMAXIMUM_MEMORY=64MB \
  -sTOTAL_STACK=8MB -Wl,--stack-first -Wl,--export=__stack_pointer 2> link.log || { cat link.log >&2; exit 1; }

cd "$B"
WABT_JS="$B/wabt-js/package" node "$HERE/meter.mjs" ngspice.wasm ngspice.metered.wat
wat2wasm ngspice.metered.wat -o ngspice.metered.wasm
wasm-validate --disable-simd --disable-multi-value ngspice.wasm
wasm-validate --disable-simd --disable-multi-value ngspice.metered.wasm
sha256sum ngspice.wasm ngspice.metered.wasm ngspice.metered.wat

cp ngspice.wasm ngspice.metered.wasm "$OUT/"
{
  echo "ngspice_url=$NGSPICE_URL"
  echo "ngspice_sha256=$NGSPICE_SHA256"
  echo "patch_sha256=$(sha256sum "$HERE/ngspice-wasm.patch" | cut -d' ' -f1)"
  echo "configure=$(echo $CONFIGURE_FLAGS)"
  echo "cflags=$CFLAGS"
  echo "source_date_epoch=$SOURCE_DATE_EPOCH"
  echo "emscripten=$(emcc --version | head -n1)"
  echo "clang=$(emcc -v 2>&1 | grep -m1 "clang version")"
  echo "binaryen=$(wasm-opt --version)"
  echo "wabt=$(wat2wasm --version)"
  echo "toolchain_lock_sha256=$(sha256sum "$HERE/toolchain.lock" | cut -d' ' -f1)"
  echo "wabt_js_url=$WABTJS_URL"
  echo "wabt_js_sha256=$WABTJS_SHA256"
  echo "metered_text_sha256=$(sha256sum ngspice.metered.wat | cut -d' ' -f1)"
} > "$OUT/BUILD-INFO.txt"
cd /; rm -rf "$B"
echo "wrote $OUT/ngspice.wasm, ngspice.metered.wasm and BUILD-INFO.txt"
