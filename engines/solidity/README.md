# Solidity compiler engine: corresponding source

The site compiles Solidity in the learner's browser with the Solidity compiler 0.8.39, which is licensed under the
**GNU GPL version 3 or later**. Serving it to visitors is distribution, so its complete corresponding source is
published here: the archives are attached to the release
[`solidity-v0.8.39`](https://github.com/noslacklabs/engine-recipe/releases/tag/solidity-v0.8.39) of this repository,
and this folder records what is served and how it was made. The EVM that runs the compiled contracts (revm-wasm) is
MIT licensed; its notices are in [`notices/`](notices).

## What is served

| File | SHA-256 |
| --- | --- |
| `soljson.mjs` (the compiler) | `cfd6d56a00829eb1e65d6e408c515e84982744f271ec86ae0e184a8ecc4c64ab` |
| `revm.wasm` (revm-wasm 0.6.0, unchanged) | `faa72b304cf621dac8251c5b602be4d46977475b71cd47137c3be38727496466` |

`soljson.mjs` is made from `soljson.js` of the npm package [`solc@0.8.39`](https://www.npmjs.com/package/solc/v/0.8.39)
(SHA-256 `90e9187293b8beac835a1e4809dd1d0b4d504965f3a6a84402d71ca7aed2b8c3`).

**Modification (2026-12-06):** one line, `export default Module;`, is appended so that a module Web Worker can load
the file. [`adapt-soljson.mjs`](adapt-soljson.mjs) does exactly that and checks both hashes.

The `soljson.js` in the npm package is the Solidity project's official build
`soljson-v0.8.39+commit.ce47f2c8.js` (SHA-256 `f0458011dbcd48eb1e8e3311ed92d2c34906e5e55bf516c626b1efaf5d44fa58`,
from <https://binaries.soliditylang.org>) with its JavaScript wrapper laid out differently: the compiled WebAssembly
embedded in the two files is identical, and so is the sequence of names and numbers in the wrapper.

We have not rebuilt the compiler ourselves. It is the upstream project's own build.

## Corresponding source

Attached to the release. [`SOURCES.sha256`](SOURCES.sha256) lists the hashes and
[`fetch-sources.sh`](fetch-sources.sh) downloads and checks them.

| Archive | What it is |
| --- | --- |
| `solidity_0.8.39.tar.gz` | Solidity 0.8.39, commit `ce47f2c8e97779e7df8b844648d3c14f6e4af292`, with its submodules (fmtlib, nlohmann-json, range-v3) and all build scripts. The upstream release source archive, unchanged. |
| `boost_1_83_0.tar.bz2` | Boost 1.83.0, linked into the compiler. |
| `z3-4.13.3.tar.gz` | Z3 4.13.3, linked into the compiler. |
| `emscripten-3.1.54.tar.gz` | Emscripten 3.1.54, whose runtime and C library sources are linked into the compiler. |

## How the official build is made

These files are inside `solidity_0.8.39.tar.gz`:

- `scripts/docker/buildpack-deps/Dockerfile.emscripten`: the build image, from `emscripten/emsdk:3.1.54`; it builds
  Z3 4.13.3 and Boost 1.83.0 (with `scripts/docker/buildpack-deps/emscripten.jam`) as static libraries.
- `.circleci/config.yml`: the exact image used,
  `ghcr.io/argotorg/solidity-buildpack-deps@sha256:f9ae0968000ca367ad2c3743a1e6b72c9f3bf32ad42960dab4ee1686d67dc259`.
- `scripts/build_emscripten.sh` and `scripts/ci/build_emscripten.sh`: configure and `make soljson`.
- `scripts/ci/pack_soljson.sh`: packs the WebAssembly into the single `soljson.js` file.

In a checkout of the source archive, `scripts/build_emscripten.sh` runs that build in the image above.

## Licences and notices

- [`notices/gpl-3.0.txt`](notices/gpl-3.0.txt): the GNU GPL version 3.
- [`notices/soljson-third-party.txt`](notices/soljson-third-party.txt): the notices of what the compiler links.
- [`notices/revm-wasm-notices.txt`](notices/revm-wasm-notices.txt): revm-wasm and revm.

## Written offer

NoSlack Labs will give anyone who asks the complete corresponding source for the Solidity compiler binary served on
the site. This offer is valid for at least three years from the date the binary was last distributed. Ask at
feedback@noslacklabs.com.
