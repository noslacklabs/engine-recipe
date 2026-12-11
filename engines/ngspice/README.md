# Circuit simulator engine (ngspice in WebAssembly)

prep.noslacklabs.com runs SPICE circuits in the browser with [ngspice](https://ngspice.sourceforge.io/) 47 compiled
to WebAssembly. ngspice is under the Modified BSD licence, but the module also contains **numparam**
(`src/frontend/numparam`), which is licensed under the **GNU Library General Public License, version 2 or later**.
Serving the module to visitors' browsers is distribution, so its complete corresponding source and this build
recipe are published here.

## Served file

| File | Bytes | What it is |
| --- | ---: | --- |
| `ngspice.metered.wasm` | 6688119 | ngspice 47 with `bank/engines/ngspice/ngspice-wasm.patch`, the batch driver and the syscall stubs in `bank/engines/ngspice/src/`, built by Emscripten 3.1.6 as a WASI module, then metered (an instruction counter added) by `bank/engines/ngspice/meter.mjs` |

`SERVED.sha256` lists its SHA-256 digest, and that of `ngspice.wasm`, the unmetered module the build makes first.
`bank/engines/ngspice/dist/BUILD-INFO.txt` is the build's own record of its inputs.

## Pinned versions

| Item | Version |
| --- | --- |
| ngspice | 47, release tarball `ngspice-47.tar.gz` from <https://sourceforge.net/projects/ngspice/files/ng-spice-rework/47/>, SHA-256 `894e649651f1838a14095e5a5439e7d3aa63e87ede14d283173fda4fcdef675f` |
| Port patch | `bank/engines/ngspice/ngspice-wasm.patch`, SHA-256 `ff5dc1e370374574f2bc441c95ff8d83108980e3ad311d209a18941ffb167527` |
| Toolchain | Ubuntu 24.04 packages emscripten 3.1.6~dfsg-7 (clang 15.0.7, lld 15, binaryen 108) and wabt 1.0.34, each pinned by SHA-256 in `bank/engines/ngspice/toolchain.lock` |
| Meter | wabt.js 1.0.39 (`wabt-1.0.39.tgz` from npm), and the meter in `bank/lib/cpp/runner.mjs` (`meterText`) |

## What the port changes

- Configured without XSPICE, OSDI, KLU, readline, FFTW, OpenMP and X, as static libraries. XSPICE (with its GPL
  table model), KLU (LGPL), OSDI (MPL 2.0) and tclspice (LGPL) are not in the module.
- `main()` becomes `ngspice_main`, called by `src/ngdriver.c`, which runs ngspice in batch mode on the deck read
  from standard input.
- `src/stubs.c` answers the system calls a browser sandbox lacks (no processes, no files beyond an in-memory
  temporary file).
- The patch makes `LONGJMP`, which only ngspice's signal and fault handlers call, an `abort()` (WebAssembly has no
  signals), and defines one option that ngspice 47 still names in `cktsopt.c` when XSPICE is disabled.

## Licences

`notices/NOTICES.txt` holds ngspice's COPYING (which includes the GNU LGPL version 2 text that covers numparam), and
the licences and notices of the rest of the module: the sparse matrix package, the Bison exception, Emscripten, musl,
dlmalloc and compiler-rt. `notices/WRITTEN-OFFER.txt` is the written offer shown with the engine.

## Corresponding source

`sources/` holds these archives, byte for byte as published upstream; `SOURCES.sha256` lists their digests
(`cd sources && sha256sum -c ../SOURCES.sha256`). The site links to the commit of this folder that matches the
engine it serves (engine id `bf0546a3d446`).

| Archive | Upstream |
| --- | --- |
| `ngspice-47.tar.gz` | ngspice 47 release tarball, <https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/47/ngspice-47.tar.gz> |
| `wabt-1.0.39.tgz` | npm package `wabt` 1.0.39 (Apache 2.0), used only at build time to print the module for the meter |

The libc (musl), dlmalloc and compiler-rt linked into the module come from the pinned Emscripten 3.1.6 package
(`emscripten`, `libclang-common-15-dev`), whose sources are in the Ubuntu archive under the versions in
`toolchain.lock`, under the permissive licences in `notices/NOTICES.txt`.

## Build

Requirements: Ubuntu 24.04 on amd64, `make`, `patch`, `curl`, Node 22 or newer, and the locked toolchain:

```bash
bash bank/engines/ngspice/build.sh --fetch-toolchain debs   # fetches the locked packages, checks their digests
sudo apt-get install ./debs/*.deb make patch curl
mkdir -p /tmp/pb-ngspice-build/downloads                     # optional: build from sources/ without downloading
cp sources/ngspice-47.tar.gz /tmp/pb-ngspice-build/downloads/
cp sources/wabt-1.0.39.tgz /tmp/pb-ngspice-build/downloads/wabt-js-1.0.39.tgz
bash bank/engines/ngspice/build.sh out
(cd out && sha256sum -c ../SERVED.sha256)
```

The script refuses to run unless each locked package is installed at exactly its locked version with its files
unchanged (`dpkg --verify`). It builds at a fixed `SOURCE_DATE_EPOCH`, so two clean builds give identical bytes.
`WORK` chooses the work folder (default `/tmp/pb-ngspice-build`).

## Layout

```
README.md, SERVED.sha256, SOURCES.sha256
sources/                          the source archives
notices/                          NOTICES.txt and WRITTEN-OFFER.txt
bank/engines/ngspice/             the build script, toolchain lock, patch, driver, stubs, meter and BUILD-INFO.txt
bank/lib/cpp/runner.mjs, text.mjs the problem bank's metering code that meter.mjs calls (and the Tcl pin it imports)
bank/lib/tcl/pin.mjs
```

The files under `bank/` are copies of the problem bank's own, at the paths the build script expects.
