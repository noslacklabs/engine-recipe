"""Append a deterministic newc archive to the pinned guest, retaining its files."""
from pathlib import Path
import gzip
import hashlib

root = Path(__file__).resolve().parents[1]
image = (root / 'x86-initrd-onig.gz').read_bytes()
archive = bytearray(gzip.decompress(image))

def align():
    archive.extend(bytes(-len(archive) % 4))

def entry(name, data, mode, ino):
    name = name.encode() + b'\0'
    fields = [ino, mode, 0, 0, 1, 1743465600, len(data), 0, 0, 0, 0, len(name), 0]
    align()
    archive.extend(b'070701' + ''.join(f'{v:08x}' for v in fields).encode() + name)
    align()
    archive.extend(data)
    align()

entry('e5-sandbox-init', b'''#!/bin/sh
set -eu
mount -t devtmpfs devtmpfs /dev
exec </dev/ttyS0 >/dev/ttyS0 2>&1
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t tmpfs -o size=4m tmpfs /tmp
exec /e5-supervisor
''', 0o100755, 1)
entry('e5-supervisor', (root/'b1-supervisor').read_bytes(), 0o100755, 2)
entry('TRAILER!!!', b'', 0, 0)
out = gzip.compress(archive, compresslevel=6, mtime=0)
(root/'b1-initrd.gz').write_bytes(out)
print(len(out),hashlib.sha256(out).hexdigest())
