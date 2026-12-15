#!/usr/bin/env bash
# E14 Kotlin, stage 2 (trial): kotlinc 2.4.21, the Kotlin/Wasm (WASI) compiler, as a GraalVM Web Image.
#
# kotlinc runs on the JVM once under GraalVM's tracing agent (its reflection and resource use is recorded while it
# compiles a sample program in both steps), then native-image --tool:svm-wasm compiles kotlinc, its jars and the entry
# class engines/kotlin/image/java/pb/kotlin/Kotlinc.java into one WebAssembly module with a JavaScript launcher.
# The Kotlin/Wasm WASI standard library is written out unpacked: Web Image has no Inflater, so the browser preloads
# its files instead of the zipped .klib.
#
# Pins: Kotlin 2.4.21 (JetBrains release zip), Binaryen version_119 (wasm-as, the version GraalVM's CI uses).
# Needs: Linux x86_64, curl, python3, the GraalVM home written by engines/kotlin/graalvm.sh, about 12 GB of RAM.
# Usage: bash engines/kotlin/kotlinc-image.sh <graalvm-home> <out-dir>   (WORK=<dir>; default ~/.cache/pb-kotlin-image)
#   NI_EXTRA=<flags> adds native-image flags, e.g. -H:+DebugNames for function names in stack traces.
#   AGENT_CONFIG=<dir> skips the JVM trace and uses that tracing-agent output instead.
#   Writes <out-dir>/kotlinc.js, <out-dir>/kotlinc.js.wasm and <out-dir>/klib/stdlib/.
set -euo pipefail

KOTLIN_VERSION=2.4.21
KOTLIN_URL=https://github.com/JetBrains/kotlin/releases/download/v$KOTLIN_VERSION/kotlin-compiler-$KOTLIN_VERSION.zip
KOTLIN_SHA256=7cc140e76daf416a0424a5557f99afd7ca89ebd463ea1101261e3e01c33e75cd
BINARYEN_URL=https://github.com/WebAssembly/binaryen/releases/download/version_119/binaryen-version_119-x86_64-linux.tar.gz
BINARYEN_SHA256=716bcf9f5f36a6f466239fbb09a925eeaf54c46411ccefac979ec649e7c06d2d
MAIN=org.jetbrains.kotlin.cli.js.KotlinWasmCompiler

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
G=$(realpath "${1:?usage: $0 <graalvm-home> <out-dir>}")
OUT=$(realpath -m "${2:?usage: $0 <graalvm-home> <out-dir>}")
WORK=$(realpath -m "${WORK:-$HOME/.cache/pb-kotlin-image}")
[ -x "$G/bin/native-image" ] && [ -f "$G/lib/libnative-image-agent.so" ] \
  || { echo "$G is not a GraalVM home from graalvm.sh (native-image and the tracing agent)" >&2; exit 1; }
mkdir -p "$WORK" "$OUT"
cd "$WORK"

fetch() { # url sha256 file
  if [ ! -f "$3" ] || ! echo "$2  $3" | sha256sum -c --quiet - 2>/dev/null; then
    curl -sSL -o "$3.$$" "$1" && mv -f "$3.$$" "$3"
  fi
  echo "$2  $3" | sha256sum -c --quiet - || { echo "$3: SHA-256 differs from the pin" >&2; exit 1; }
}
unzip_to() { # zip dir
  rm -rf "$2" && python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$1" "$2"
}

fetch "$KOTLIN_URL" "$KOTLIN_SHA256" kotlin-compiler.zip
fetch "$BINARYEN_URL" "$BINARYEN_SHA256" binaryen.tar.gz
unzip_to kotlin-compiler.zip kotlin
rm -rf binaryen && mkdir binaryen && tar -xzf binaryen.tar.gz -C binaryen --strip-components=1
K=$WORK/kotlin/kotlinc/lib
CP=$K/kotlin-compiler.jar:$K/annotations-13.0.jar:$K/kotlin-stdlib.jar:$K/kotlin-reflect.jar
CP=$CP:$K/kotlin-script-runtime.jar:$K/kotlinx-coroutines-core-jvm.jar

# The standard library, unpacked, at the path the browser uses too.
unzip_to "$K/kotlin-stdlib-wasm-wasi.klib" "$OUT/klib/stdlib"

# Trace kotlinc on the JVM over both steps, with the arguments the browser passes.
rm -rf agent trace && mkdir -p agent trace
if [ -n "${AGENT_CONFIG:-}" ]; then
  cp -r "$AGENT_CONFIG"/. agent/
else
cp "$HERE/image/trace/main.kt" trace/main.kt
JAVA=("$G/bin/java" -Xmx4g --enable-native-access=ALL-UNNAMED --sun-misc-unsafe-memory-access=allow)
WASI=(-kotlin-home "$OUT/klib" -Xwasm-target=wasm-wasi -libraries "$OUT/klib/stdlib" -ir-output-name main)
"${JAVA[@]}" -agentlib:native-image-agent=config-output-dir="$WORK/agent" -cp "$CP" "$MAIN" \
  "${WASI[@]}" -nopack -ir-output-dir trace/klib trace/main.kt
"${JAVA[@]}" -agentlib:native-image-agent=config-merge-dir="$WORK/agent" -cp "$CP" "$MAIN" \
  "${WASI[@]}" -Xir-produce-js -Xinclude=trace/klib -ir-output-dir trace/wasm
[ -f trace/wasm/main.wasm ] || { echo "the JVM trace run wrote no main.wasm" >&2; exit 1; }
fi

# kotlinc sets each command-line flag through a reflective setter call; the trace records only the flags it saw.
# Every public accessor of the argument classes, from KotlinWasmCompilerArguments up, is registered too.
rm -rf args && mkdir args
python3 - "$G/bin/javap" "$CP" org.jetbrains.kotlin.cli.common.arguments.KotlinWasmCompilerArguments \
  > args/reachability-metadata.json <<'EOF'
import json, re, subprocess, sys
javap, cp, cls = sys.argv[1:4]
entries = []
while cls and cls != "java.lang.Object":
    text = subprocess.run([javap, "-public", "-cp", cp, cls], check=True, capture_output=True, text=True).stdout
    methods = []
    for m in re.finditer(r"^\s+public [^(]*?\b((?:set|get|is)[A-Z]\w*)\(([^)]*)\);$", text, re.M):
        params = [t.strip() for t in m.group(2).split(",") if t.strip()]
        methods.append({"name": m.group(1), "parameterTypes": params})
    entries.append({"type": cls, "methods": methods})
    sup = re.search(r"\bclass \S+ extends (\S+)", text)
    cls = sup.group(1) if sup else None
json.dump({"reflection": entries}, sys.stdout, indent=1)
EOF
echo "argument accessors registered: $(grep -c '"name"' args/reachability-metadata.json)"

# The entry class and the file-system bridge.
rm -rf classes && mkdir classes
"$G/bin/javac" --add-modules org.graalvm.webimage.api -cp "$CP" -d classes \
  "$HERE/fs/java/pb/kotlin/fs/KotlinVfs.java" "$HERE/image/java/pb/kotlin/Kotlinc.java"

# kotlin-compiler.jar keeps shaded jline's native-image.properties (the REPL's terminal), which names a
# reflection-config.json the jar does not contain: that configuration is excluded.
# -H:+AddAllCharsets: IntelliJ's CharsetToolkit, which reads every source file, looks up UTF-32BE and UTF-32LE in
# its static initializer, and an image holds only a few charsets by default.
cd "$OUT"
PATH="$WORK/binaryen/bin:$PATH" "$G/bin/native-image" --tool:svm-wasm -H:-AutoRunVM -J-Xmx11g -H:+AddAllCharsets \
  -cp "$WORK/classes:$CP" -H:ConfigurationFileDirectories="$WORK/agent,$WORK/args" \
  --exclude-config '.*/kotlin-compiler\.jar' 'META-INF/native-image/org\.jline/.*' \
  ${NI_EXTRA:-} -o kotlinc pb.kotlin.Kotlinc
rm -f kotlinc.js.wat
ls -l kotlinc.js kotlinc.js.wasm
echo "kotlinc as a Web Image: $OUT/kotlinc.js"
