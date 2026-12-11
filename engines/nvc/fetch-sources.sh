#!/usr/bin/env bash
# Downloads the VHDL engine's corresponding source from this repository's release and checks every hash.
# Each archive is `git archive` of the upstream commit named in README.md.
# Usage: ./fetch-sources.sh [target folder]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
target="${1:-$here/sources}"
base="https://github.com/noslacklabs/engine-recipe/releases/download/nvc-a50d0f839a73"

mkdir -p "$target"
while read -r _ name; do
  [ -f "$target/$name" ] || curl -fL --retry 3 -o "$target/$name" "$base/$name"
done < "$here/SOURCES.sha256"
(cd "$target" && sha256sum -c "$here/SOURCES.sha256")
