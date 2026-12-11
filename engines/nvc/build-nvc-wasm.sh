#!/usr/bin/env bash
# Reproducible build of NVC (VHDL compiler and simulator, GPL-3.0-or-later) to WebAssembly for E7.
# One nvc.wasm runs in a browser module Web Worker and in Node (CI), so problems are verified with the
# exact engine learners run. The same nvc.wasm then compiles the VHDL-2008 std, nvc and ieee libraries
# (their format depends on pointer size, so a native nvc cannot make them).
#
# Port notes (patches/nvc-1.23.1-wasm.patch):
#  - built with --disable-llvm: the JIT interpreter runs everything, no native code generation;
#  - -sMEMORY64 (compile) / -sMEMORY64=2 (link): NVC's interpreter keeps pointers in a 64-bit union
#    and leaves the upper half stale on wasm32, so pointers are made 64-bit and lowered onto wasm32 memory;
#  - "INTERNAL" foreign symbols resolve from a static table (no dlopen); a learner's own foreign
#    (VHPIDIRECT) subprogram finds nothing and fails cleanly; libffi is a stub that refuses every call;
#  - E7_FUEL caps interpreter instructions (exit 124), E7_DEPTH caps the call depth (exit 125);
#  - two upstream bugs that only bite on wasm: a jit_scalar_t passed through varargs (resolution
#    functions) and a mismatched object_copy_fn_t prototype (wasm traps on signature mismatch);
#  - no threads, no terminal (plain output), munmap is a no-op, aligned allocations via posix_memalign.
#
# Needs: Linux, git, autoconf, automake, bison, flex, make, python3, node >= 22, and emsdk.
# Usage: build-nvc-wasm.sh <out-dir>
set -euo pipefail

NVC_REPO=https://github.com/nickg/nvc
NVC_TAG=r1.23.1
NVC_COMMIT=fab54a9e96964b431050d837e163c22282a1df6c
ZLIB_REPO=https://github.com/madler/zlib
ZLIB_TAG=v1.3.1
ZSTD_REPO=https://github.com/facebook/zstd
ZSTD_TAG=v1.5.7
EMSDK_VERSION=6.0.6
WORK=${WORK:-$HOME/e7-build}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")
JOBS=$(nproc)

source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
emcc --version | head -n1 | grep -q " $EMSDK_VERSION " || { echo "need emscripten $EMSDK_VERSION" >&2; exit 1; }
M64="-O2 -sMEMORY64"

mkdir -p "$WORK" && cd "$WORK"
SR="$WORK/sysroot"; rm -rf "$SR"; mkdir -p "$SR/include" "$SR/lib"

# zlib and zstd, as static memory64 libraries.
[ -d zlib ] || git clone -q --depth 1 -b "$ZLIB_TAG" "$ZLIB_REPO" zlib
( cd zlib && git clean -qfdx && for f in adler32 compress crc32 deflate gzclose gzlib gzread gzwrite infback \
    inffast inflate inftrees trees uncompr zutil; do emcc $M64 -DHAVE_UNISTD_H -DHAVE_STDARG_H -c $f.c; done \
  && emar rcs "$SR/lib/libz.a" ./*.o && cp zlib.h zconf.h "$SR/include/" )
[ -d zstd ] || git clone -q --depth 1 -b "$ZSTD_TAG" "$ZSTD_REPO" zstd
( cd zstd && git clean -qfdx && emmake make -s -C lib -j"$JOBS" libzstd.a CFLAGS="$M64" ZSTD_LEGACY_SUPPORT=0 \
    ZSTD_NO_ASM=1 >/dev/null && cp lib/libzstd.a "$SR/lib/" && cp lib/zstd.h lib/zstd_errors.h lib/zdict.h "$SR/include/" )

# Stubs: libffi (refuses every call), unwinding (no backtraces), sigsuspend and sem_timedwait.
cp "$HERE/stubs/ffi.h" "$SR/include/"
( cd "$SR/lib" && emcc $M64 -I"$SR/include" -c "$HERE/stubs/ffi_stub.c" -o ffi_stub.o \
  && emcc $M64 -c "$HERE/stubs/unwind_stub.c" -o unwind_stub.o && emcc $M64 -c "$HERE/stubs/sig_stub.c" -o sig_stub.o \
  && emar rcs libffi.a ffi_stub.o && emar rcs libunwstub.a unwind_stub.o sig_stub.o && rm -f ./*.o )

# NVC itself.
[ -d nvc ] || git clone -q "$NVC_REPO" nvc
cd nvc
git checkout -q -f "$NVC_COMMIT"
git clean -qfdx
git apply "$HERE/patches/nvc-1.23.1-wasm.patch"
./autogen.sh >/dev/null 2>&1
mkdir -p build && cd build
emconfigure ../configure --host=wasm32-unknown-emscripten --build="$(sh ../config.guess)" \
  --disable-llvm --disable-tcl --disable-lto --disable-default-paths \
  CFLAGS="$M64" LDFLAGS="-sMEMORY64=2" LIBS="-L$SR/lib -lunwstub" \
  zlib_CFLAGS="-I$SR/include" zlib_LIBS="-L$SR/lib -lz" libffi_CFLAGS="-I$SR/include" libffi_LIBS="-L$SR/lib -lffi" \
  libzstd_CFLAGS="-I$SR/include" libzstd_LIBS="-L$SR/lib -lzstd" >/dev/null
mkdir -p src src/cov
printf '#define GIT_SHA "%s"\n' "$NVC_TAG" > src/gitsha.h
make -s src/cov/cov-style.h >/dev/null
LDF="-O2 -sMEMORY64=2 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sMAXIMUM_MEMORY=512MB -sSTACK_SIZE=8MB \
-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sFORCE_FILESYSTEM=1 -sEXIT_RUNTIME=1 -sINVOKE_RUN=0 \
-sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV -sEXPORT_NAME=createNvc"
emmake make -s -j"$JOBS" bin/nvc CFLAGS="$M64 -I$SR/include" CPPFLAGS="-I$SR/include" PTHREAD_CFLAGS= PTHREAD_LIBS= \
  LDFLAGS="$LDF" >/dev/null

# The libraries: replay, through the wasm nvc, the commands NVC 1.23.1's Makefile runs for the VHDL-2008
# std, nvc and ieee libraries (lib-cmds-1.23.1.txt, taken from `make -n -B` on a native build of this commit).
cp "$HERE/lib-cmds-1.23.1.txt" lib-cmds.txt
cp bin/nvc bin/nvc.mjs
node "$HERE/build-libs.mjs" "$PWD/bin/nvc.mjs" "$PWD" lib-cmds.txt

mkdir -p "$OUT"
install -m 0644 bin/nvc.mjs bin/nvc.wasm "$OUT/"
node "$HERE/pack-libs.mjs" lib "$OUT/nvc-libs-core.bin" --core
node "$HERE/pack-libs.mjs" lib "$OUT/nvc-libs-fixed.bin" --fixed
cat > "$OUT/BUILD-INFO.txt" <<INFO
nvc_repo=$NVC_REPO
nvc_commit=$NVC_COMMIT
zlib=$ZLIB_TAG zstd=$ZSTD_TAG
emscripten=$(emcc --version | head -n1)
patch_sha256=$(sha256sum "$HERE/patches/nvc-1.23.1-wasm.patch" | cut -d' ' -f1)
INFO
( cd "$OUT" && sha256sum nvc.wasm nvc.mjs nvc-libs-core.bin nvc-libs-fixed.bin )
