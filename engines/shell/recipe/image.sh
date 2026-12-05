#!/usr/bin/env bash
set -eu
arch="$1"
spike="$HOME/e5-spike"
base="$spike/out-$arch"
target="$base/target"
out=$(pwd)
export TMPDIR="$spike/tmp" LC_ALL=C TZ=UTC
test -s "$base/images/rootfs.tar"
imgroot="$spike/bench-pruned-$arch${2:-}"
mkdir -p "$imgroot"
# Use the rootfs tar metadata for ownership in the production recipe. The timing
# fixture has no permission assertions over shipped system files.
rsync -aH --exclude=git-imap-send --exclude=git-daemon --exclude=git-http-backend --exclude=git-shell --exclude=scalar --exclude=gitweb --exclude=git-p4 --exclude=git-cvsserver "$target/" "$imgroot/"
cp init.sh "$imgroot/e5-init"
chmod 755 "$imgroot/e5-init"
if [ "$arch" = x86 ]; then
 (cd "$imgroot" && find . -print0 | LC_ALL=C sort -z | "$spike/tools/usr/bin/cpio" --quiet -0 -o -H newc --owner=0:0 --reproducible; python3 "$out/devices.py") | python3 "$out/normalize.py" | gzip -n -6 >"$out/x86-initrd${2:-}.gz"
else
 img="$spike/bench-rv.ext2"
 truncate -s 80M "$img"
 /usr/sbin/mke2fs -q -t ext2 -F -b 1024 -m 0 -d "$imgroot" "$img"
 printf 'cd /dev\nmknod console c 5 1\nmknod null c 1 3\n' | /usr/sbin/debugfs -w "$img"
 mkdir -p "$out/jslinux-2019-12-21/matched-rv"
 python3 - "$img" "$out/jslinux-2019-12-21/matched-rv" <<'PY'
import pathlib,sys
dest=pathlib.Path(sys.argv[2])
n=0
with open(sys.argv[1],'rb') as src:
    while block:=src.read(256*1024):
        (dest/f'blk{n:09}.bin').write_bytes(block)
        n+=1
(dest/'blk.txt').write_text('{block_size:256,n_block:%d}' % n)
PY
fi
