#!/usr/bin/env bash
# Download the corresponding source and pinned build inputs of the Linux shell engine into <dir>
# (default: $E5_INPUTS_DIR or ~/e5-inputs), in the layout rebuild/rebuild.sh expects, then check
# every file against base/SOURCES.sha256. Files already present with the right hash are kept.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEST=$(realpath -m "${1:-${E5_INPUTS_DIR:-$HOME/e5-inputs}}")
TAG=${E5_SOURCE_TAG:-shell-44cfba8e0e7b}
RELEASE="https://github.com/noslacklabs/engine-recipe/releases/download/$TAG"

mkdir -p "$DEST"
tail -n +2 "$HERE/SOURCE-ASSETS.tsv" | while IFS=$'\t' read -r path sum bytes from; do
  target="$DEST/$path"
  if [ -f "$target" ] && [ "$(sha256sum "$target" | cut -d' ' -f1)" = "$sum" ]; then
    continue
  fi
  case "$from" in
    release:*) url="$RELEASE/${from#release:}" ;;
    *) url="$from" ;;
  esac
  mkdir -p "$(dirname "$target")"
  echo "fetch $path ($bytes bytes)"
  curl -fsSL --retry 3 -o "$target.part" "$url"
  mv "$target.part" "$target"
done

(cd "$DEST" && sha256sum -c --quiet "$HERE/base/SOURCES.sha256")
echo "verified $(grep -c . "$HERE/base/SOURCES.sha256") files in $DEST against base/SOURCES.sha256"
