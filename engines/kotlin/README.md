# Kotlin engine (kotlinc 2.4.21 as a GraalVM Web Image)

prep.noslacklabs.com compiles Kotlin to WebAssembly (WASI) in the browser using the official Kotlin 2.4.21 compiler
(`org.jetbrains.kotlin.cli.js.KotlinWasmCompiler`) compiled ahead-of-time to WasmGC with GraalVM Community Web Image
(`native-image --tool:svm-wasm`).

## Served files

| File | Bytes | SHA-256 | What it is |
| --- | ---: | --- | --- |
| `kotlin-stdlib-wasm-wasi.klib` | 3859935 | `abd951acd75aeef2a08f01b3b0437afa04ba05a3b7eecf44748ab2f80a2e6bf8` | Kotlin/Wasm WASI standard library 2.4.21 from `kotlin-compiler-2.4.21.zip`, unpacked in the browser into the in-memory filesystem |
| `kotlinc.js` | 111743 | `7a2cf78c88bcc887abb56e8c57f9f5e73b11679712a650c843177872087bf33c` | Web Image JavaScript launcher wrapped as an ES module (`createLauncher`) |
| `kotlinc.js.wasm.part0.gz` | 6563849 | `edac4cb7e841e7cc5709449e55c619006609b8012ddbce8553ae2943a332ef80` | Part 0 of `kotlinc.js.wasm` (20 MiB raw slices, deterministic gzip) |
| `kotlinc.js.wasm.part1.gz` | 7639060 | `8720c4a2d08bc509c7f65b941a825a448767d41726eda9fcea703caaec141882` | Part 1 of `kotlinc.js.wasm` |
| `kotlinc.js.wasm.part2.gz` | 8135731 | `bd43bebac94289cc5f2a00a8df407760fc14d7018b442cf714f0a31b310d9787` | Part 2 of `kotlinc.js.wasm` |
| `kotlinc.js.wasm.part3.gz` | 4504419 | `c7ec13838c480e37d86b3ffda2d45f36ac109750abcfd0620bbcbef451f08a00` | Part 3 of `kotlinc.js.wasm` |

[`expected.sha256`](expected.sha256) lists the six served file digests and [`BUILD-INFO.txt`](BUILD-INFO.txt) records the
full build metadata (including the joined `kotlinc.js.wasm` size of `77922835` bytes and SHA-256
`65328e2e7f1d1f7c66d654c9528887b887b11faccee2b10fe3691c07c6d17595`).

## Licences

- **Kotlin 2.4.21 compiler & `kotlin-stdlib-wasm-wasi.klib`:** Apache License, Version 2.0 ([`notices/APACHE-2.0.txt`](notices/APACHE-2.0.txt), [`notices/KOTLIN-NOTICE.txt`](notices/KOTLIN-NOTICE.txt)).
- **GraalVM Community Web Image runtime, SubstrateVM, Graal compiler runtime classes, generated JS launcher, and OpenJDK 25 class library:** GNU General Public License, version 2, with the Classpath Exception ([`notices/GPL-2.0-CLASSPATH-EXCEPTION.txt`](notices/GPL-2.0-CLASSPATH-EXCEPTION.txt)).
- **GWT/Rhino-derived JS parser error classes (`org.jetbrains.kotlin.js.parser.ErrorReporter`, `JsParserException`, `AbortParsingException`):** dual-licensed `NPL-1.1 OR GPL` in `kotlin-compiler.jar`, compiled into `kotlinc.js.wasm` and redistributed under the **GPL-2.0-or-later** option ([`notices/THIRD-PARTY-LICENSES.txt`](notices/THIRD-PARTY-LICENSES.txt)).
- **GraalVM SDK (`org.graalvm.*`):** Universal Permissive License v1.0 ([`notices/UPL-1.0.txt`](notices/UPL-1.0.txt)).
- **Shaded Jimfs & Guava and other third-party components:** Apache-2.0 and permissive notices listed in [`notices/KOTLIN-NOTICE.txt`](notices/KOTLIN-NOTICE.txt) and [`notices/THIRD-PARTY-LICENSES.txt`](notices/THIRD-PARTY-LICENSES.txt).
- **Written offer:** [`notices/WRITTEN-OFFER.txt`](notices/WRITTEN-OFFER.txt).

## Pinned upstream sources

| Component | Upstream | Version / Commit |
| --- | --- | --- |
| GraalVM CE & Web Image | [oracle/graal](https://github.com/oracle/graal) | `95ce1499c8c96ab7d5a6697c5b4bf42160f3b68b` (GraalVM Community 25.4.4.1.1) |
| Graal build tool (`mx`) | [graalvm/mx](https://github.com/graalvm/mx) | Tag `7.85.1` |
| Labs OpenJDK 25 | [graalvm/labs-openjdk](https://github.com/graalvm/labs-openjdk) | Tag `jvmci-25.4-b23` (`labsjdk-ce-25.0.4.1.1+1-jvmci-25.4-b23-linux-amd64.tar.gz`, SHA-256 `871a0de0c24c35cbc17b364f9c3e322c709a85edd52d7ad5143bbb302c41232f`) |
| Kotlin compiler & stdlib | [JetBrains/kotlin](https://github.com/JetBrains/kotlin) | Tag `v2.4.21` (`kotlin-compiler-2.4.21.zip`, SHA-256 `7cc140e76daf416a0424a5557f99afd7ca89ebd463ea1101261e3e01c33e75cd`) |
| Binaryen (build-time `wasm-as` only) | [WebAssembly/binaryen](https://github.com/WebAssembly/binaryen) | Tag `version_119` (`binaryen-version_119-x86_64-linux.tar.gz`, SHA-256 `716bcf9f5f36a6f466239fbb09a925eeaf54c46411ccefac979ec649e7c06d2d`) |

## What the patches and bridge add

- [`patches/graalvm-webimage-caller.patch`](patches/graalvm-webimage-caller.patch): allows null `Reflection.getCallerClass()` in `ensureMemberAccess` and `RecomputedFields.getAccessCheckClass` (needed by `SafePublicationLazyImpl`).
- [`patches/graalvm-webimage-cputime.patch`](patches/graalvm-webimage-cputime.patch): backs current-thread CPU/user time in `SubstrateThreadMXBean` with `System.nanoTime()` for kotlinc's `PerformanceManager`.
- [`patches/graalvm-webimage-io.patch`](patches/graalvm-webimage-io.patch): fixes Web Image `FileInputStream.isRegularFile()`, `FileOutputStream.close()` / append mode, and `RandomAccessFile` EOF handling.
- [`patches/graalvm-webimage-locking.patch`](patches/graalvm-webimage-locking.patch): adds `UNSTRUCTURED_LOCKING` exception support in `WebImageImplicitExceptionsFeature` and `ImplicitExceptions`.
- [`patches/graalvm-webimage-sam.patch`](patches/graalvm-webimage-sam.patch): skips redeclared `java.lang.Object` methods (`equals`, `hashCode`, `toString`) in Web Image's SAM interface check.
- [`fs/`](fs/): pure-JS in-memory filesystem (`bridge.mjs`), Jimfs host sync/export bridge (`KotlinVfs.java`), and standalone probe (`FsProbe.java`, `harness.mjs`, `build-probe.sh`).
- [`image/`](image/): `Kotlinc.java` entry point (one-shot and `--resident` compilation modes), `trace/main.kt` tracing workload, and Node/Chromium verification runners (`run-kotlinc.mjs`, `check-chromium.mjs`).

## Building

Requirements: Linux x86_64 with `git`, `curl`, `python3`, `gcc`, zlib headers, Node 22 or newer, and ~12 GB RAM.

1. Build GraalVM Community with Web Image (`ni` and `niwasm`) and the tracing agent:

   ```bash
   bash graalvm.sh out-graalvm
   ```

2. Trace `kotlinc` on the JVM (or pass `AGENT_CONFIG=<dir>`) and compile the `kotlinc` Web Image:

   ```bash
   bash kotlinc-image.sh out-graalvm/graalvm out-image
   ```

3. Pack the ES module launcher, stripped/split/gzipped Wasm parts, stdlib klib, and `BUILD-INFO.txt`:

   ```bash
   node pack.mjs out-image ~/.cache/pb-kotlin-image/kotlin/kotlinc/lib/kotlin-stdlib-wasm-wasi.klib dist
   ```

**Reproducibility note:** GraalVM Web Image rebuilds produce a byte-identical `kotlinc.js`, while `kotlinc.js.wasm`
is not byte-identical across rebuilds (even with a pinned agent trace and `--parallelism=1`, GraalVM Native Image
analysis/reflection ordering varies slightly across runs). Rebuilt images provide byte-identical **functional
reproduction**: compiling Kotlin programs produces byte-identical `main.wasm` and `main.mjs` outputs matching the
JVM `kotlinc` reference build.
