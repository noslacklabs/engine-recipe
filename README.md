# Browser engines: build recipes

This repository holds the corresponding-source build recipes for the copyleft engines that
[prep.noslacklabs.com](https://prep.noslacklabs.com) runs in the learner's browser and in CI. Each engine has its own
folder with a README, its licence notices, the recipe or the exact upstream build it uses, and its complete
corresponding source (in the repository or as a release). The site's Licenses page links each engine to the commit
of this repository that matches the build it serves.

| Engine | Licence | Where |
| --- | --- | --- |
| Icarus Verilog, upstream master of 2026-08-10 (Verilog simulation) | GPL-2.0-or-later | this page |
| Linux shell (v86 guest: Linux, Bash, BusyBox, GNU tools, Git) | GPL-2.0, GPL-3.0-or-later and others, per component | [`engines/shell`](engines/shell/README.md), release `shell-44cfba8e0e7b` |
| Solidity compiler 0.8.39 | GPL-3.0-or-later | [`engines/solidity`](engines/solidity/README.md), release `solidity-v0.8.39` |
| Java compiler (OpenJDK javac and TeaVM) | GPL-2.0 with the Classpath Exception; Apache-2.0 | [`engines/java`](engines/java/README.md), release `java-2a72bbae4168` |
| VHDL engine (NVC r1.23.1) | GPL-3.0-or-later | [`engines/nvc`](engines/nvc/README.md) |
| Circuit simulator (ngspice 47) | Modified BSD; numparam LGPL-2.0-or-later | [`engines/ngspice`](engines/ngspice/README.md) |
| Static timing engine (OpenSTA 3.2.0 with Tcl 8.6.18 and CUDD 3.0.0) | GPL-3.0-or-later | [`engines/opensta`](engines/opensta/README.md) |
| Kotlin compiler (kotlinc 2.4.21 on GraalVM Web Image) | Apache-2.0; GPL-2.0 with Classpath Exception; GPL-2.0-or-later (JS parser error classes); UPL-1.0 | [`engines/kotlin`](engines/kotlin/README.md), release `kotlin-b6d7cf7c9d01` |
| R (GNU R 4.6.0, webR 0.6.1's build) | GPL-3.0 | [`engines/r`](engines/r/README.md), release `r-4b98890f9e73` |

The rest of this page is the Icarus Verilog recipe:

- **Icarus Verilog** (`ivlpp`, `ivl`, `vvp`) compiled to WebAssembly with Emscripten.

Icarus Verilog is licensed under the **GNU GPL version 2 or later**. Serving the compiled
`ivl.wasm` and `vvp.wasm` to visitors' browsers is distribution, so the source, the port
patch and this build recipe are published here.

This repository contains only engine builds: no application, no problem content, no private code.

## Pinned versions

| Item | Version |
| --- | --- |
| Upstream repository | <https://github.com/steveicarus/iverilog> |
| Upstream commit | `1d2aa1b6fa0add7723c99d624a9df01d3dec9282` (master, 2026-08-10) |
| Emscripten SDK | `6.0.6` (commit `ce75e06884093bcefb86a6b8fd56a5d62a4cc245`) |
| Port patch | `build/patches/iverilog-wasm-port.patch`, SHA-256 `7ec42204beae0926d51a6ba2a9091a2b8a35d9cec9159f3d41d0e6d6bf3a109b` |
| Build mode | `WASM_MODE=release` (`-O3`) |

`build/patches/iverilog-wasm-port.patch` is adapted from the `wasm` work in the GPL fork
**<https://github.com/AlexMercer12138/iverilog>** by AlexMercer12138. Credit for the original
Node-only WebAssembly port is theirs; this patch rebases it onto the pinned upstream commit,
adds a `wasm-runtime` make target, and changes the Emscripten environment from `node` to
`web,worker,node` so the same binaries run in the browser, a Web Worker and Node. The release
flags are in the patch's `WASM_COMMON_FLAGS` (`-O3`, `-sMODULARIZE=1`, `-sEXPORT_ES6=1`,
`-sEXPORT_NAME=createIvl`, `-sALLOW_MEMORY_GROWTH=1`, `-sMAXIMUM_MEMORY=2147483648`,
`-sEXPORTED_RUNTIME_METHODS='["callMain","FS"]'`).

## Build

Requirements: Linux or WSL with `git`, `make`, `autoconf`, `bison`, `flex`, `gperf`, a native
C/C++ compiler (build-time helpers), and [emsdk](https://github.com/emscripten-core/emsdk)
6.0.6.

1. Install emsdk 6.0.6 into `~/emsdk` (or point `EMSDK` at it):
   ```bash
   git clone https://github.com/emscripten-core/emsdk ~/emsdk
   cd ~/emsdk && ./emsdk install 6.0.6 && ./emsdk activate 6.0.6
   ```
2. Install `gperf` with your package manager. Without sudo, `apt-get download gperf` and
   `dpkg -x gperf_*.deb ~/.local` works; the script adds `$GPREFIX/usr/bin` (`~/.local` by
   default) to `PATH`.
3. Build and verify:
   ```bash
   ./verify.sh
   ```
   This clones the pinned upstream commit into `build/.work/`, applies the patch,
   configures (`--enable-wasm --host=wasm32-unknown-emscripten`), runs
   `make wasm-runtime WASM_MODE=release`, writes six files plus `BUILD-INFO.txt` into
   `build/out/`, and compares their SHA-256 hashes with `expected.sha256`.

The build script can also be run on its own: `build/build-iverilog-wasm.sh <out-dir>`.
`WORK` overrides the work directory, `EMSDK` the emsdk location, `GPREFIX` the gperf prefix.

**Time:** a full run clones Icarus, runs `autoconf`, compiles the Icarus sources natively for
the build-time helpers and three Emscripten targets. Budget roughly 15-30 minutes on 8 cores,
plus the emsdk download on the first run. The initial export of this recipe did not rerun the
build on the publishing machine (Windows); the published hashes are the ones produced by the
original Linux/WSL build recorded in `BUILD-INFO.txt`.

## Checking a build against what the site serves

The site stages the engine at `/engines/<runtime-id>/icarus/dist/` and checks every byte
against a pinned manifest before serving. To check a local build or a staged copy:

```bash
./verify.sh --compare build/out
./verify.sh --compare path/to/staged/engines/<runtime-id>/icarus/dist
./verify.sh --check-patch        # only the patch hash
```

`expected.sha256` is the list of files that were actually staged for the site. Sizes are from
the same staged copy.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `ivlpp.wasm` | 100875 | `6b013d07e7a21ea4956bd834b336a8e897a0806a9f8cc7a57aaccd02025e8b72` |
| `ivlpp.mjs` | 59990 | `458fe038466406c5851ec47932b4fce0e089b8bc0ffe68f193b663c312da01e0` |
| `ivl.wasm` | 1864874 | `d08148d1d8d9e276eeca06a9b45a2fa1102a93cb06dfa9bbaf8380469bee5828` |
| `ivl.mjs` | 66279 | `a0685b17d4f79ac9c2327ecf3315df99c9e041a22d8b4e9cb02b28545939d311` |
| `vvp.wasm` | 1188553 | `1dd209c4a182cc3271cac19f949182bfcf22e96de6714dd181555b5c55fed24f` |
| `vvp.mjs` | 64852 | `58d3a291b00296b9502c330edfa7378b10d116e236ac647685a7701d3018d8d5` |

The staged engine folder also contains this build script, the patch, the driver
(`ivl-engine.mjs`) and `BUILD-INFO.txt` (which records the upstream commit and Emscripten
version of the build) so the served files can be traced back to this recipe.

## Layout

```
README.md                         this file
LICENSE                           GPL-2.0 (the license of Icarus and of the patches here)
NOTICE                            Icarus Verilog copyright and what this covers
THIRD-PARTY.md                    other engines the site serves (Yosys, YoWASP, Pyodide, NumPy)
expected.sha256                   hashes of the six served engine files
verify.sh                         rebuild and compare
build/build-iverilog-wasm.sh      the build script
build/patches/iverilog-wasm-port.patch
engines/<name>/                   the other engines, each with its own README and licence notes:
                                  shell, solidity, java, nvc, ngspice, opensta, kotlin
```

## License

The Icarus build script and patch in this repository are distributed under the **GNU General Public
License, version 2 or later**, the same terms as Icarus Verilog. See `LICENSE` and `NOTICE`. Each folder under
`engines/` states the licence of its own files and of the engine it builds.
The Icarus Verilog source itself is not vendored here; clone the pinned commit as described
above (the build script does this automatically).
