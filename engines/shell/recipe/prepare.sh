#!/usr/bin/env bash
# Run from the spike's recipe folder in WSL. Reuse the pinned x86 build.
set -euo pipefail
recipe=$(pwd -P)
spike="${E5_BUILD_DIR:-$HOME/e5-spike}"
src="$spike/buildroot-2025.02.1"
out="$spike/out-x86"
export PATH="$spike/tools/usr/bin:$spike/tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export BR2_DL_DIR="$spike/dl" TMPDIR="$spike/tmp" LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1743465600
br() { make -C "$src" O="$out" -j4 "$@"; }
cp "$spike/x86.defconfig" "$recipe/x86.defconfig"
printf '%s\n' BR2_PACKAGE_ONIGURUMA=y >> "$recipe/x86.defconfig"
cp "$recipe/x86.defconfig" "$spike/b1-x86.defconfig"
br BR2_DEFCONFIG="$spike/b1-x86.defconfig" defconfig
br oniguruma
br jq-dirclean
br jq
br all
cp "$out/.config" "$recipe/buildroot.config"
cp "$spike/kernel-out/.config" "$recipe/kernel.config"
cd "$recipe/.."
bash image.sh x86 -onig
cd "$recipe"
br legal-info
mkdir -p legal-info
cp -a "$out/legal-info/." legal-info/
