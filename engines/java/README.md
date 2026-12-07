# Java engine (OpenJDK javac and TeaVM in WebAssembly)

prep.noslacklabs.com compiles and runs Java in the browser with four files, derived on 2026-12-07 from the npm
package `@live-codes/java-wasm` 0.1.0:

| Served file | Derived from | What the derivation changes |
| --- | --- | --- |
| `compiler-e3.wasm` | `compiler.wasm` | javac's `ConstFold.fold2`: constant integer division by zero is left to run time, `MIN_VALUE / -1` does not trap, and constant floating-point `%` is the IEEE 754 remainder. |
| `compile-classlib-e3.bin` | `compile-classlib-teavm.bin` | `java.lang.System`, `Double` and `Float` declarations; the JavaScript interop and URL classes removed. |
| `runtime-classlib-e3.bin` | `runtime-classlib-teavm.bin` | Class library behaviour made to match OpenJDK 21 (hash iteration order, `Random`, formatting and others), virtual time, no threads. |
| `java-runtime-glue.mjs` | `compiler.wasm-runtime.js` | No `eval` or `new Function`, so that it runs under a strict content security policy. |

## Licences

The binaries contain OpenJDK 25 javac (GPL 2.0 with the Classpath Exception), TeaVM 0.14.1 and teavm-javac
(Apache 2.0). Texts and notices are in [`notices/`](notices/), including the written offer shown with the engine.

## Corresponding source

The release that links to this folder carries these archives; `SOURCES.sha256` lists their digests and
`fetch-sources.sh` downloads them again from that release and checks them. Each is the upstream GitHub
archive named below, byte for byte.

| Archive | Upstream |
| --- | --- |
| `jdk25u-6c48f4ed707b.tar.gz` | [openjdk/jdk25u](https://github.com/openjdk/jdk25u) at `6c48f4ed707bf0b15f9b6098de30db8aae6fa40f`, the revision the build downloads for javac |
| `teavm-javac-d1514ab06d36.tar.gz` | [Vsprocessing/teavm-javac](https://github.com/Vsprocessing/teavm-javac) at `d1514ab06d3690b0bc227b70fd2a7ff196b3b0a6` |
| `live-codes-java-6a651fab510e.tar.gz` | [live-codes/java](https://github.com/live-codes/java) at `6a651fab510e712328ec164eb7af7de50e782e99`, the commit of the npm package: its patches, Dockerfile and build notes |
| `teavm-0.14.1.tar.gz` | [konsoletyper/teavm](https://github.com/konsoletyper/teavm), tag `0.14.1` |

## Building

1. The upstream binaries: follow `patches/README.md` and `patches/Dockerfile` in the live-codes/java archive (Linux,
   JDK 25, Binaryen 133). It applies the patches to teavm-javac and builds with Gradle. NoSlack Labs does not rebuild
   them; the files used are the ones published in the npm package, whose SHA-256 digests are in `patches/manifest.json`.
2. The served files, from the npm package (Node 22 or newer):

   ```bash
   mkdir work && cd work
   npm install --ignore-scripts --no-save @live-codes/java-wasm@0.1.0
   node ../derive.mjs --modules . --out served
   ```

   `derive.mjs` compares each result with `SERVED.sha256`. The derivation code in [`bank/`](bank/) is the code the
   site's problem bank runs.
