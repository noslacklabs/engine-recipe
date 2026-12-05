#!/bin/bash
# Run under wsl -u root unshare --mount --propagation private. /opt is an
# alias inside that namespace only, giving Kbuild a path without spaces.
set -eu
work=$(pwd)
toolchain=$1
[ "$(readlink /proc/self/ns/mnt)" != "$(readlink /proc/1/ns/mnt)" ]
mkdir -p .b1-kbuild
mount -t tmpfs -o size=3G tmpfs .b1-kbuild
mount --bind .b1-kbuild /opt
cd /opt
export TMPDIR=/opt LC_ALL=C TZ=UTC ARCH=i386 CROSS_COMPILE="$toolchain/i686-linux-"
export KBUILD_BUILD_TIMESTAMP='2025-04-01 00:00:00 UTC' KBUILD_BUILD_USER=e5 KBUILD_BUILD_HOST=build KBUILD_BUILD_VERSION=1
printf '%s  %s\n' 230e89b07b0ab82e74f07ecc1bee3105dca81d0ef4a97f900929c407249b6ac7 "$work/recipe/inputs/linux-6.12.20.tar.xz" | sha256sum -c -
tar xf "$work/recipe/inputs/linux-6.12.20.tar.xz"
cd linux-6.12.20
python3 "$work/recipe/limit-kernel.py" .
cp "$work/recipe/kernel.config" .config
make -j4 olddefconfig
make -j4 bzImage
cp arch/x86/boot/bzImage "$work/b1-bzImage"
sha256sum "$work/b1-bzImage"
