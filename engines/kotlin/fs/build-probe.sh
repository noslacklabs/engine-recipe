#!/usr/bin/env bash
# Build the E14 Kotlin FS probe as a GraalVM Web Image (WasmGC) into <out-dir>.
#
# Usage:
#   GRAALVM_HOME=~/e14-out/graalvm bash engines/kotlin/fs/build-probe.sh <out-dir>
#
# Optional environment variables:
#   WASM_AS_PATH   Path to Binaryen's wasm-as if not already on PATH.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
GRAALVM_HOME=${GRAALVM_HOME:-"$HOME/e14-out/graalvm"}
OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")

[ -x "$GRAALVM_HOME/bin/native-image" ] || { echo "Missing $GRAALVM_HOME/bin/native-image" >&2; exit 1; }
[ -x "$GRAALVM_HOME/bin/javac" ] || { echo "Missing $GRAALVM_HOME/bin/javac" >&2; exit 1; }

CLASSES="$OUT/classes"
rm -rf "$CLASSES"
mkdir -p "$CLASSES"

"$GRAALVM_HOME/bin/javac" \
  --add-modules org.graalvm.webimage.api \
  -d "$CLASSES" \
  "$HERE/java/pb/kotlin/fs/KotlinVfs.java" \
  "$HERE/java/pb/kotlin/fs/FsProbe.java"

EXTRA_ARGS=()
if [ -n "${WASM_AS_PATH:-}" ]; then
  EXTRA_ARGS+=("-H:WasmAsPath=$WASM_AS_PATH")
fi

"$GRAALVM_HOME/bin/native-image" \
  --tool:svm-wasm \
  -H:-AutoRunVM \
  "${EXTRA_ARGS[@]}" \
  -cp "$CLASSES" \
  pb.kotlin.fs.FsProbe \
  -o "$OUT/fsprobe"

ls -lh "$OUT/fsprobe.js" "$OUT/fsprobe.js.wasm"
