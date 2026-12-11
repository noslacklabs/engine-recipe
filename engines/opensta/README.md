# Static timing engine (OpenSTA in WebAssembly)

prep.noslacklabs.com runs static timing analysis scripts in the browser with
[OpenSTA](https://github.com/parallaxsw/OpenSTA) 3.2.0, compiled to WebAssembly together with its own Tcl 8.6.18
interpreter and CUDD 3.0.0. OpenSTA is licensed under the **GNU GPL version 3 or later**, so the module is too.
Serving it to visitors' browsers is distribution, so its complete corresponding source and this build recipe are
published here, and the upstream sources are attached to this engine's release.

## Served files

| File | What it is |
| --- | --- |
| `opensta.metered.wasm` | OpenSTA, Tcl and CUDD with the driver and stubs in `recipe/engines/opensta/src/`, built by Emscripten 6.0.6 and then metered (fuel and call depth) by `recipe/engines/opensta/meter.mjs` |

`SERVED.sha256` lists its SHA-256 digest (13,475,378 bytes). The site runs it in a Web Worker with
`recipe/lib/opensta/engine.mjs` and `recipe/lib/opensta/runner.mjs`, which admit only that digest.
`recipe/engines/opensta/dist/BUILD-INFO.txt` is the build's own record of its inputs.

## Pinned versions

| Item | Version |
| --- | --- |
| OpenSTA | <https://github.com/parallaxsw/OpenSTA>, commit `499e6e723c6a9aa341673a36d619104fa6822b23` (tree `dae8970d0d7d5b3dcc355524f4239096b7b2096b`) |
| Tcl | <https://github.com/tcltk/tcl>, `core-8-6-18`, commit `a41461296ca77d5f558703d6efd6694232141520` (tree `7284198af1755343d0adafa9543a4201089831be`), with `recipe/engines/tcl/tcl-lp64.patch` |
| CUDD | <https://github.com/cuddorg/cudd>, 3.0.0, commit `f54f533303640afd5dbe47a05ebeabb3066f2a25` (tree `842ede7c817bc33e9cc63e3a53b2269365a6d7fa`) |
| zlib | 1.3.2, as bundled in that Tcl commit (`compat/zlib`) |
| Eigen | 3.4.0 headers (Ubuntu 24.04 `libeigen3-dev` 3.4.0-4build0.1) |
| Emscripten SDK | `6.0.6` (emscripten commit `ce75e06884093bcefb86a6b8fd56a5d62a4cc245`) |
| wabt | native 1.0.37 and wabt.js 1.0.39, by SHA-256 (build tools only) |
| Generators | flex 2.6.4, bison 3.8.2, SWIG 4.2.0, cmake 3.28.3 |

## What the port adds

- `src/e13main.cc`: the program's entry point. It reads one framed input (the script, the design files and stdin),
  writes the files into an in-memory working folder, runs OpenSTA's own start-up and sources the script as
  `sta -no_splash -exit` does. It line-buffers stdout and sends reports, warnings and `puts stderr` there in order.
- `src/netstubs.c`: network lookups that always fail, so the module needs nothing but WASI.
- `meter.mjs` with `lib/opensta/runner.mjs`: rewrites the built module so every loop and call is charged fuel and call
  depth is capped. OpenSTA uses C++ exceptions, so the meter also restores the depth in every exception handler.
- `tcl-lp64.patch`: makes Tcl's integer conversions (`int()`, `format`, `scan`, `binary`) use 64-bit C `long` as
  on Linux, where WebAssembly's `long` is 32 bits, so scripts print what `tclsh` prints.

OpenSTA, CUDD and Eigen are not modified.

## Corresponding source

The release [`opensta-cbcfb400897f`](https://github.com/noslacklabs/engine-recipe/releases/tag/opensta-cbcfb400897f)
(named for the engine id the site serves) holds these archives. `SOURCES.sha256` lists their digests
(`sha256sum -c SOURCES.sha256` in the folder you downloaded them to).

| Archive | Upstream |
| --- | --- |
| `OpenSTA-499e6e723c6a.tar.gz` | `git archive` of parallaxsw/OpenSTA at `499e6e723c6a9aa341673a36d619104fa6822b23` |
| `tcl-core-8-6-18-a41461296ca7.tar.gz` | `git archive` of tcltk/tcl at `a41461296ca77d5f558703d6efd6694232141520` |
| `cudd-3.0.0-f54f53330364.tar.gz` | `git archive` of cuddorg/cudd at `f54f533303640afd5dbe47a05ebeabb3066f2a25` |
| `eigen-3.4.0-ubuntu-headers.tar.gz` | the Eigen 3.4.0 headers and CMake files the build compiled against |

The libc (musl), libc++, libc++abi, libunwind and compiler-rt linked into the module come from Emscripten 6.0.6
(<https://github.com/emscripten-core/emscripten> at `ce75e06884093bcefb86a6b8fd56a5d62a4cc245`, `system/lib`), under
the permissive licences in `notices/NOTICES.txt`.

## Build

Requirements: Linux (tested on Ubuntu 24.04) with `git`, `curl`, `tar`, `patch`, `make`, cmake 3.28, flex 2.6.4,
bison 3.8.2, SWIG 4.2.0 and the Eigen 3.4.0 headers (`apt install cmake flex bison swig libeigen3-dev`), Node 22 or
newer, and [emsdk](https://github.com/emscripten-core/emsdk) 6.0.6 in `~/emsdk` (or `EMSDK` pointing at it).

```bash
cd recipe
bash engines/opensta/build.sh ../out
cd .. && sha256sum -c <(sed 's#  #  out/#' SERVED.sha256)
```

The script fetches the pinned commits (checking each tree hash) and the wabt releases (checking each SHA-256), builds
Tcl, CUDD and OpenSTA with Emscripten, links the driver, meters the module and writes `opensta.wasm`,
`opensta.metered.wasm` and `BUILD-INFO.txt`. Two builds in different folders give identical bytes. The files in
`recipe/` keep the paths they have in the site's own source, because the script and meter find each other by them.

## Licences

The module as a whole is under the GPL version 3 or later. `notices/NOTICES.txt` holds the GPL text and the licences
and notices of everything in it: OpenSTA, Tcl, CUDD (BSD-3-Clause), Eigen (MPL-2.0, headers only), flex, the Bison
exception, zlib, Emscripten, musl, compiler-rt, libc++, libc++abi and libunwind. The recipe, driver, stubs, meter and
runner in this folder are distributed under the same GPL-3.0-or-later terms.
