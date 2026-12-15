#!/usr/bin/env bash
# E14 Kotlin, stage 1 (trial): GraalVM Community with Web Image (native-image --tool:svm-wasm), built from oracle/graal
# source. Oracle ships Web Image prebuilt only in Oracle GraalVM (GraalVM Free Terms and Conditions, not open source);
# its source, web-image/ in oracle/graal, is GPLv2 with the Classpath Exception like the rest of Native Image, so the
# engine is built with a GraalVM built here from that source.
#
# Pins: oracle/graal at the commit GraalVM Community 25.4.4.1.1 is built from, mx 7.85.1, labs-openjdk
# jvmci-25.4-b23 (the JVMCI JDK that release builds with). The patches in engines/kotlin/graalvm-*.patch are applied
# before the build (see each patch's header).
#
# Needs: Linux x86_64, git, curl, python3, gcc, zlib headers, about 6 GB of RAM. Takes about 10 minutes on 4 cores.
# Usage: bash engines/kotlin/graalvm.sh <out-dir>   (WORK=<dir> for the work folder; default ~/.cache/pb-kotlin-graalvm,
#   not /tmp: WSL empties /tmp when an idle distro restarts.)
#   Writes <out-dir>/graalvm (the GraalVM home: bin/native-image, lib/svm/tools/svm-wasm and the tracing agent
#   lib/libnative-image-agent.so, which records kotlinc's reflection and resource use on the JVM).
set -euo pipefail

GRAAL_GIT=https://github.com/oracle/graal
GRAAL_COMMIT=95ce1499c8c96ab7d5a6697c5b4bf42160f3b68b      # GraalVM Community 25.4.4.1.1
MX_GIT=https://github.com/graalvm/mx
MX_TAG=7.85.1
LABSJDK_URL=https://github.com/graalvm/labs-openjdk/releases/download/jvmci-25.4-b23/labsjdk-ce-25.0.4.1.1%2B1-jvmci-25.4-b23-linux-amd64.tar.gz
LABSJDK_SHA256=871a0de0c24c35cbc17b364f9c3e322c709a85edd52d7ad5143bbb302c41232f

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")
WORK=$(realpath -m "${WORK:-$HOME/.cache/pb-kotlin-graalvm}")
mkdir -p "$WORK" "$OUT"
cd "$WORK"

fetch() { # url sha256 file
  if [ ! -f "$3" ] || ! echo "$2  $3" | sha256sum -c --quiet - 2>/dev/null; then
    curl -sSL -o "$3.$$" "$1" && mv -f "$3.$$" "$3"
  fi
  echo "$2  $3" | sha256sum -c --quiet - || { echo "$3: SHA-256 differs from the pin" >&2; exit 1; }
}
checkout() { # git-url commit-or-tag dir
  [ -d "$3/.git" ] || git init -q "$3"
  git -C "$3" fetch -q --depth 1 "$1" "$2"
  git -C "$3" -c advice.detachedHead=false checkout -q --force FETCH_HEAD
  git -C "$3" clean -qfdx
}

fetch "$LABSJDK_URL" "$LABSJDK_SHA256" labsjdk.tar.gz
[ -x labsjdk/bin/java ] || { rm -rf labsjdk && mkdir labsjdk && tar -xzf labsjdk.tar.gz -C labsjdk --strip-components=1; }
checkout "$MX_GIT" "refs/tags/$MX_TAG" mx
checkout "$GRAAL_GIT" "$GRAAL_COMMIT" graal
for p in "$HERE"/patches/graalvm-*.patch "$HERE"/graalvm-*.patch; do
  [ -e "$p" ] || continue
  git -C graal apply --whitespace=nowarn "$p"
done

export JAVA_HOME="$WORK/labsjdk" PATH="$WORK/mx:$PATH" MX_PYTHON=python3 MX_ALT_OUTPUT_ROOT="$WORK/mxbuild"
MX=(mx --dy /substratevm,/web-image --components=ni,niwasm --native-images=lib:native-image-agent)
# Build only the GraalVM distribution and what it needs. A bare `mx build` builds every project of the loaded
# suites, tests and benchmarks included, and SVM_LLVM (Native Image's LLVM backend, not part of ni or niwasm)
# pulls a large LLVM download from lafo.ssw.uni-linz.ac.at (it ran at a few KB/s on 2026-12-13).
dist=$(cd graal/vm && "${MX[@]}" graalvm-dist-name | tail -1)
(cd graal/vm && "${MX[@]}" build --dependencies "$dist")
home=$(cd graal/vm && "${MX[@]}" graalvm-home | tail -1)
[ -x "$home/bin/native-image" ] && [ -f "$home/lib/svm/tools/svm-wasm/builder/svm-wasm.jar" ] \
  && [ -f "$home/lib/libnative-image-agent.so" ] \
  || { echo "the GraalVM home has no native-image, no Web Image (svm-wasm) or no tracing agent" >&2; exit 1; }
rm -rf "$OUT/graalvm" && cp -a "$home" "$OUT/graalvm"
echo "GraalVM with Web Image: $OUT/graalvm"
