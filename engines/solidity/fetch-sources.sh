#!/usr/bin/env bash
# Downloads the Solidity engine's corresponding source from this repository's release and checks every hash.
# Usage: ./fetch-sources.sh [target folder]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
target="${1:-$here/sources}"
base="https://github.com/noslacklabs/engine-recipe/releases/download/solidity-v0.8.39"

mkdir -p "$target"
while read -r _ name; do
  [ -f "$target/$name" ] || curl -fL --retry 3 -o "$target/$name" "$base/$name"
done < "$here/SOURCES.sha256"
(cd "$target" && sha256sum -c "$here/SOURCES.sha256")
