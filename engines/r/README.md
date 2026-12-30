# R engine (GNU R 4.6.0 in WebAssembly)

prep.noslacklabs.com runs R programs in the browser with [GNU R](https://www.r-project.org/) 4.6.0, in the
WebAssembly build that the [webR](https://github.com/r-wasm/webr) project publishes as version 0.6.1. The engine as a
whole is under the **GNU General Public License, version 3**. Serving it to visitors' browsers is distribution, so its
corresponding source and the recipe that makes the served files are published here.

## Served files

| File | Bytes | What it is |
| --- | ---: | --- |
| `R.metered.wasm.part0.gz` | 12550559 | `R.wasm` of the npm package `webr` 0.6.1, with instruction, call-depth and memory limits added by `recipe/tools/lib/meter-binary.mjs`, gzipped |
| `r-files.pack.part0.gz` | 1005891 | `libRblas.so`, `libRlapack.so`, the time zones and the graphics device's font files of the same package, and the R package codetools 0.2-19, packed and gzipped |

`SERVED.sha256` lists their SHA-256 digests. `recipe/engines/r/dist/BUILD-INFO.txt` is the build's own record of its
inputs. The engine id is `a63a0b87f29d`. It was `4b98890f9e73` until the notice for Zstandard was added to `NOTICES.txt`,
which is served and counts towards the id; the two files above are the same bytes under both ids.

No R or webR code is changed: the limits are added to the finished module. None of webR's JavaScript is served.

## Corresponding source

`SOURCES.sha256` lists the SHA-256 digest of every archive below, byte for byte as its address serves it. All but one
are in `sources/` (`cd sources && sha256sum -c --ignore-missing ../SOURCES.sha256`). The LLVM archive is over GitHub's
100 MB file limit, so it is in this repository's release
[`r-4b98890f9e73`](https://github.com/noslacklabs/engine-recipe/releases/tag/r-4b98890f9e73), named after the first id.

| Archive | Upstream | Checked against |
| --- | --- | --- |
| `webr-0.6.1.tar.gz` | webR, tag `v0.6.1` (commit `8fc4ecf3f7526dfc30c4c1780796e3b293b334ee`), <https://github.com/r-wasm/webr/archive/refs/tags/v0.6.1.tar.gz>: the build scripts, the patches to R and the R package `webr` | no published checksum |
| `R-4.6.0.tar.gz` | GNU R, with BLAS, LAPACK and the time zone database, <https://cran.r-project.org/src/base/R-4/R-4.6.0.tar.gz> | SHA-256 in the [R 4.6.0 release announcement](https://stat.ethz.ch/pipermail/r-announce/2026/000722.html) |
| `codetools_0.2-19.tar.gz` | codetools, <https://cran.r-project.org/src/contrib/Archive/codetools/codetools_0.2-19.tar.gz> | no published checksum |
| `pcre2-10.39.tar.gz` | PCRE2, <https://github.com/PhilipHazel/pcre2/releases/download/pcre2-10.39/pcre2-10.39.tar.gz> | no published checksum |
| `xz-5.2.5.tar.gz` | XZ Utils (liblzma), <https://tukaani.org/xz/xz-5.2.5.tar.gz/download> | no published checksum |
| `zstd-1.5.5.tar.gz` | Zstandard, <https://github.com/facebook/zstd/archive/refs/tags/v1.5.5.tar.gz> | no published checksum |
| `zlib-1.3.1.tar.gz` | zlib, <https://github.com/madler/zlib/archive/refs/tags/v1.3.1.tar.gz> | SHA-512 in Emscripten 5.0.7, `tools/ports/zlib.py` |
| `bzip2-1.0.6.zip` | bzip2, <https://github.com/emscripten-ports/bzip2/archive/1.0.6.zip> | SHA-512 in Emscripten 5.0.7, `tools/ports/bzip2.py` |
| `freetype-VER-2-13-3.zip` | FreeType, <https://github.com/freetype/freetype/archive/VER-2-13-3.zip> | SHA-512 in Emscripten 5.0.7, `tools/ports/freetype.py` |
| `flang-wasm-2ca3981a28a5.tar.gz` | the build of the Fortran compiler and its runtime, the commit webR's tag names for `tools/flang`, <https://github.com/r-wasm/flang-wasm/archive/2ca3981a28a541bcf48ea1e6146c96dea57ec9f2.tar.gz> | no published checksum |
| `llvm-project-c2d615152b29.tar.gz` (release) | LLVM with webR's Flang patches, the commit flang-wasm's `flake.nix` names, <https://github.com/r-wasm/llvm-project/archive/c2d615152b29ddd6efab74ed8be773078d3f9595.tar.gz> | no published checksum |

Where no checksum is published, the digest in `SOURCES.sha256` is the one we computed on 30 December 2026 from the
file at that address.

Two of these versions come from what the published module says about itself: it names Emscripten 5.0.7 as its compiler,
whose ports are the zlib, bzip2 and FreeType above, and it contains Zstandard 1.5.5, because webR's release build makes
all of webR's optional libraries. webR's makefiles name more optional libraries; we found none of the others in the
module. webR's build clones the `wasm` branch of its LLVM fork without naming a commit; the commit above was the head
of that branch when webR 0.6.1 was built. The copy of libgfortran's files that webR carries is in the webR archive.

The compiler, Emscripten 5.0.7 with its musl C library, is a public release under the MIT licence:
<https://github.com/emscripten-core/emscripten/tree/5.0.7>.

## Licences

`notices/NOTICES.txt` holds the GNU GPL versions 3 and 2, R's own COPYRIGHTS, and the notices of the libraries in the
module, Zstandard's included.

## Build

The served files, from the published webR package (Linux with Node 22 and `dpkg-deb`):

```bash
node recipe/engines/r/build.mjs out
(cd out && sha256sum -c ../SERVED.sha256)
```

It downloads the webR package from the npm registry and Ubuntu's build of codetools, checks both against the SHA-256
digests in `recipe/engines/r/downloads.json`, and gives the same bytes each time.

`R.wasm`, `libRblas.so` and `libRlapack.so` themselves, from source: unpack `webr-0.6.1.tar.gz` and follow its
`README.md`. Its release job (`.github/workflows/deploy.yml`) runs `make all` in `libs/` and then `make`. The archives
above are the ones its makefiles download for the parts served here. We use webR's published build and have not
repeated this step.

## Layout

```
README.md, SERVED.sha256, SOURCES.sha256
sources/    the source archives (LLVM is in the release)
notices/    NOTICES.txt
recipe/     the build script, the meter and the host code, at the paths the build script expects
```
