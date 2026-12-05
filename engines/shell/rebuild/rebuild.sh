#!/usr/bin/env bash
# Standalone rootless source rebuild for the Linux shell engine (E5).
# Builds all 12 files pinned for `shell` in engines.yaml into <out-dir>.
set -euo pipefail

OUT=$(realpath -m "${1:?usage: $0 <out-dir>}")
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SHELL_DIR=$(cd "$HERE/.." && pwd)
REPO=$(cd "$SHELL_DIR/../.." && pwd)
CACHE=${E5_INPUTS_DIR:-$HOME/e5-inputs}
JOBS=${E5_JOBS:-$(nproc)}

umask 022
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1743465600

WORK=$(mktemp -d "${E5_REBUILD_TMP:-/tmp}/e5-rebuild.XXXXXX")
cleanup() {
  if [ -d "$WORK" ]; then
    chmod -R u+w "$WORK" 2>/dev/null || true
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT

peak_kb=0
record_disk() {
  local kb
  kb=$(du -sk "$WORK" 2>/dev/null | cut -f1 || echo 0)
  if [ "${kb:-0}" -gt "$peak_kb" ]; then
    peak_kb=$kb
  fi
}

now_s() { date +%s; }

echo "[rebuild] work=$WORK cache=$CACHE jobs=$JOBS out=$OUT"

# Phase 1: Verify pinned inputs, restore Buildroot dl cache, extract host tools.
t0=$(now_s)
python3 "$HERE/prepare-inputs.py" --repo "$REPO" --cache "$CACHE" --work "$WORK"
t1=$(now_s)
record_disk
echo "[timing] inputs=$((t1 - t0))s disk_kb=$peak_kb"

# Copy recipe scripts and hand-written JS into $WORK so the isolated mount namespace is self-contained.
mkdir -p "$WORK/repo/engines/shell/recipe" "$WORK/repo/engines/shell/dist/recipe" "$WORK/out" "$WORK/tmp"
cp -a "$SHELL_DIR/recipe/." "$WORK/repo/engines/shell/recipe/"
for f in b1-assets.mjs b1-case-worker.mjs b1-machine.mjs b1-part.mjs b1-wire.mjs; do
  cp "$SHELL_DIR/dist/$f" "$WORK/repo/engines/shell/dist/$f"
done
cp "$SHELL_DIR/dist/recipe/restore-pages.mjs" "$WORK/repo/engines/shell/dist/recipe/restore-pages.mjs"

# Block any accidental network fetch during Buildroot.
mkdir -p "$WORK/no-net-bin"
for tool in wget curl; do
  cat > "$WORK/no-net-bin/$tool" <<'STUB'
#!/bin/sh
echo "ERROR: Buildroot attempted an unexpected download ($0 $*)" >&2
exit 1
STUB
  chmod 0755 "$WORK/no-net-bin/$tool"
done

# Run Phases 2-4 in a rootless user+mount namespace:
# - outer unshare -r -m sets up private bind mounts (/opt and /home/sushant/e5-spike)
# - inner unshare --user --map-user/--map-group drops back to the caller's non-root uid/gid
#   so tar, configure, coreutils, and fakeroot run as a normal non-root user.
REAL_UID=$(id -u)
REAL_GID=$(id -g)
mkdir -p "$WORK/kbuild" "$WORK/spike"
chmod 0755 "$WORK/kbuild" "$WORK/spike"
WORK="$WORK" JOBS="$JOBS" REAL_UID="$REAL_UID" REAL_GID="$REAL_GID" unshare -r -m --propagation private bash -euo pipefail <<'OUTER_NS'
mount --bind "$WORK/kbuild" /opt
if [ -d /home/sushant/e5-spike ]; then
  mount --bind "$WORK/spike" /home/sushant/e5-spike
else
  mount -t tmpfs -o size=8G tmpfs /home
  mkdir -p /home/sushant/e5-spike
  mount --bind "$WORK/spike" /home/sushant/e5-spike
fi

exec unshare --user --map-user="$REAL_UID" --map-group="$REAL_GID" bash -euo pipefail <<'NS_EOF'
now_s() { date +%s; }

export PATH="$WORK/no-net-bin:$WORK/tools/usr/bin:$WORK/tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export BR2_DL_DIR="$WORK/dl" TMPDIR="$WORK/tmp" LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1743465600

# Phase 2: Buildroot + pruned rootfs cpio image.
tb0=$(now_s)
tar -xf "$WORK/inputs/buildroot-2025.02.1.tar.xz" -C "$WORK"
BR_SRC="$WORK/buildroot-2025.02.1"
BR_OUT="/home/sushant/e5-spike/out-x86"
make -C "$BR_SRC" O="$BR_OUT" BR2_DEFCONFIG="$WORK/repo/engines/shell/recipe/x86.defconfig" defconfig >/dev/null
make -C "$BR_SRC" O="$BR_OUT" BR2_JLEVEL="$JOBS" all >/dev/null

IMGROOT="$WORK/imgroot"
mkdir -p "$IMGROOT"
rsync -aH \
  --exclude=git-imap-send --exclude=git-daemon --exclude=git-http-backend \
  --exclude=git-shell --exclude=scalar --exclude=gitweb \
  --exclude=git-p4 --exclude=git-cvsserver \
  "$BR_OUT/target/" "$IMGROOT/"
cp "$WORK/repo/engines/shell/recipe/init.sh" "$IMGROOT/e5-init"
chmod 755 "$IMGROOT/e5-init"
# Buildroot's skeleton-init-common, busybox, and bash each append to /etc/shells in
# package-install order (not normalized by BR2_REPRODUCIBLE=y). The pinned
# incremental e5-spike build installed busybox -> finalize -> bash; match that order.
printf '/bin/ash\n/bin/sh\n/bin/bash\n' > "$IMGROOT/etc/shells"
chmod 0644 "$IMGROOT/etc/shells"
mkdir -p "$WORK/overlay/recipe"
(
  cd "$IMGROOT"
  find . -print0 | LC_ALL=C sort -z | "$WORK/tools/usr/bin/cpio" --quiet -0 -o -H newc --owner=0:0 --reproducible
  python3 "$WORK/repo/engines/shell/recipe/devices.py"
) | python3 "$WORK/repo/engines/shell/recipe/normalize.py" | gzip -n -6 > "$WORK/overlay/x86-initrd-onig.gz"
tb1=$(now_s)
echo "[timing] buildroot=$((tb1 - tb0))s"
echo "[disk] buildroot_kb=$(du -sk "$WORK" 2>/dev/null | cut -f1)"

# Phase 3: Instrumented guest kernel (b1-bzImage) in /opt.
tk0=$(now_s)
(
  cd /opt
  export TMPDIR=/opt ARCH=i386 CROSS_COMPILE="$BR_OUT/host/bin/i686-linux-"
  export KBUILD_BUILD_TIMESTAMP='2025-04-01 00:00:00 UTC' KBUILD_BUILD_USER=e5 KBUILD_BUILD_HOST=build KBUILD_BUILD_VERSION=1
  tar -xf "$WORK/inputs/linux-6.12.20.tar.xz"
  cd linux-6.12.20
  python3 "$WORK/repo/engines/shell/recipe/limit-kernel.py" .
  cp "$WORK/repo/engines/shell/recipe/kernel.config" .config
  make -j"$JOBS" olddefconfig >/dev/null
  make -j"$JOBS" bzImage >/dev/null
  cp arch/x86/boot/bzImage "$WORK/out/b1-bzImage"
)
tk1=$(now_s)
echo "[timing] kernel=$((tk1 - tk0))s"
echo "[disk] kernel_kb=$(du -sk "$WORK" 2>/dev/null | cut -f1)"

# Phase 4: Supervisor binary + deterministic guest overlay (b1-initrd.gz).
ts0=$(now_s)
"$BR_OUT/host/bin/i686-linux-gcc" -std=gnu11 -Os -Wall -Wextra -Werror \
  -o "$WORK/overlay/b1-supervisor" "$WORK/repo/engines/shell/recipe/b1-supervisor.c"
cp "$WORK/repo/engines/shell/recipe/guest-overlay.py" "$WORK/overlay/recipe/guest-overlay.py"
python3 "$WORK/overlay/recipe/guest-overlay.py" >/dev/null
# BUILD.md ran `python recipe/guest-overlay.py` on Windows Python, which writes RFC 1952
# gzip header byte 9 (OS) as 0xff (unknown) instead of Linux zlib's 0x03 (Unix).
python3 - "$WORK/overlay/b1-initrd.gz" "$WORK/out/b1-initrd.gz" <<'PY'
import pathlib, sys
data = bytearray(pathlib.Path(sys.argv[1]).read_bytes())
assert data[:3] == b"\x1f\x8b\x08"
data[9] = 0xff
pathlib.Path(sys.argv[2]).write_bytes(data)
PY
ts1=$(now_s)
echo "[timing] supervisor_overlay=$((ts1 - ts0))s"
NS_EOF
OUTER_NS
record_disk

# Phase 5: v86 WASM + deterministic profile + BIOS blobs + hand-written JS.
tv0=$(now_s)
mkdir -p "$WORK/v86/recipe"
cp "$WORK/repo/engines/shell/recipe/bound-wasm.mjs" "$WORK/repo/engines/shell/recipe/deterministic-profile.mjs" "$WORK/v86/recipe/"
tar -xzf "$WORK/inputs/v86-0.5.476.tgz" -C "$WORK/v86" package/build/v86.wasm package/build/libv86.mjs
node "$WORK/v86/recipe/bound-wasm.mjs"
node "$WORK/v86/recipe/deterministic-profile.mjs"
cp "$WORK/v86/b1-v86.wasm" "$WORK/out/b1-v86.wasm"
cp "$WORK/v86/b1-deterministic-v86.mjs" "$WORK/out/b1-deterministic-v86.mjs"
tar -xzf "$WORK/inputs/v86-9457e7a2.tar.gz" -C "$WORK/out" --strip-components=2 --wildcards "*/bios/seabios.bin" "*/bios/vgabios.bin"

mkdir -p "$OUT/recipe"
for f in b1-assets.mjs b1-case-worker.mjs b1-machine.mjs b1-part.mjs b1-wire.mjs; do
  install -m 0644 "$WORK/repo/engines/shell/dist/$f" "$OUT/$f"
done
install -m 0644 "$WORK/repo/engines/shell/dist/recipe/restore-pages.mjs" "$OUT/recipe/restore-pages.mjs"
for f in b1-bzImage b1-initrd.gz b1-v86.wasm b1-deterministic-v86.mjs seabios.bin vgabios.bin; do
  install -m 0644 "$WORK/out/$f" "$OUT/$f"
done
tv1=$(now_s)
record_disk
echo "[timing] v86_and_js=$((tv1 - tv0))s"
echo "[timing] total=$((tv1 - t0))s peak_disk_kb=$peak_kb"
