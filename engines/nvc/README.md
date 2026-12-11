# VHDL engine (NVC in WebAssembly)

prep.noslacklabs.com analyses, elaborates and simulates VHDL-2008 in the browser with
[NVC](https://github.com/nickg/nvc) r1.23.1 compiled to WebAssembly. NVC is licensed under the
**GNU GPL version 3 or later**. Serving the compiled module to visitors' browsers is distribution, so its complete
corresponding source, the port patch and this build recipe are published here.

## Served files

| File | What it is |
| --- | --- |
| `nvc.mjs`, `nvc.wasm` | NVC r1.23.1 with `patches/nvc-1.23.1-wasm.patch`, linked with zlib 1.3.1, zstd 1.5.7 and the stubs in `stubs/`, built by Emscripten 6.0.6 |
| `nvc-libs-core.bin` | NVC's STD, IEEE, NVC and Synopsys libraries for VHDL-2008, compiled by that same `nvc.wasm` (VITAL is not served) |
| `nvc-libs-fixed.bin` | The IEEE fixed-point and floating-point packages, loaded only for a design that uses them |
| `nvc-engine.mjs` | The driver the site loads in a Web Worker: runs one simulation per fresh instance with instruction, depth, output and file limits |

`SERVED.sha256` lists their SHA-256 digests. `dist/BUILD-INFO.txt` is the build's own record of its inputs.

## Pinned versions

| Item | Version |
| --- | --- |
| NVC | <https://github.com/nickg/nvc>, tag `r1.23.1`, commit `fab54a9e96964b431050d837e163c22282a1df6c` |
| zlib | <https://github.com/madler/zlib>, tag `v1.3.1` |
| zstd | <https://github.com/facebook/zstd>, tag `v1.5.7` (used under its BSD licence) |
| Emscripten SDK | `6.0.6` (emscripten commit `ce75e06884093bcefb86a6b8fd56a5d62a4cc245`) |
| Port patch | `patches/nvc-1.23.1-wasm.patch`, SHA-256 `9e01cc9eaa175b4b2e8d3ec56ac0aa1eb66234c45d05c2f63c0948d60fc79c9f` |

## What the port changes

- Built with `--disable-llvm`: NVC's JIT interpreter runs everything; no native code is generated.
- Compiled with `-sMEMORY64` and linked with `-sMEMORY64=2`: NVC's interpreter keeps pointers in a 64-bit union, so
  pointers are made 64-bit and lowered onto 32-bit WebAssembly memory.
- Foreign symbols that NVC marks `INTERNAL` resolve from a static table instead of `dlopen`. libffi is a stub that
  refuses every call, so a design's own foreign (VHPIDIRECT) subprogram fails cleanly.
- `E7_FUEL` caps interpreter instructions (exit 124) and `E7_DEPTH` caps call depth (exit 125).
- Two fixes for upstream bugs that only show on WebAssembly: a `jit_scalar_t` passed through varargs (resolution
  functions) and a mismatched `object_copy_fn_t` prototype.
- No threads and no terminal; `munmap` is a no-op; aligned allocations use `posix_memalign`.

## Licences

The module as a whole is under the GPL version 3 or later. `notices/NOTICES.txt` holds the GPL text and the licences
and notices of everything in it: zlib, zstd, NVC's third-party files, the IEEE and Synopsys packages, Emscripten,
musl, dlmalloc and compiler-rt. `notices/WRITTEN-OFFER.txt` is the written offer shown with the engine.

## Corresponding source

`sources/` holds these archives (`git archive` of the commit named, with the folder prefix shown); `SOURCES.sha256`
lists their digests (`cd sources && sha256sum -c ../SOURCES.sha256`). The site links to the commit of this folder that
matches the engine it serves (engine id `a50d0f839a73`).

| Archive | Upstream |
| --- | --- |
| `nvc-r1.23.1-fab54a9e9696.tar.gz` | nickg/nvc at `fab54a9e96964b431050d837e163c22282a1df6c` |
| `zlib-1.3.1.tar.gz` | madler/zlib, tag `v1.3.1` |
| `zstd-1.5.7.tar.gz` | facebook/zstd, tag `v1.5.7` |

The libc (musl), dlmalloc and compiler-rt linked into the module come from Emscripten 6.0.6
(<https://github.com/emscripten-core/emscripten> at `ce75e06884093bcefb86a6b8fd56a5d62a4cc245`, `system/lib`),
under the permissive licences in `notices/NOTICES.txt`.

## Build

Requirements: Linux with `git`, `autoconf`, `automake`, `bison`, `flex`, `make`, `python3`, Node 22 or newer, and
[emsdk](https://github.com/emscripten-core/emsdk) 6.0.6 in `~/emsdk` (or `EMSDK` pointing at it).

```bash
./build-nvc-wasm.sh out
sha256sum -c <(grep -v nvc-engine.mjs SERVED.sha256 | sed 's#  #  out/#')
```

The script clones the pinned commits into `$WORK` (default `~/e7-build`), applies the patch, builds zlib, zstd, the
stubs and NVC, then compiles the libraries by replaying, through the WebAssembly NVC, the commands in
`lib-cmds-1.23.1.txt` (taken from NVC's own makefile for this commit). Two clean builds give identical bytes.
