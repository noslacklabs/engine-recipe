#!/usr/bin/env bash
set -euo pipefail
spike="${E5_BUILD_DIR:-$HOME/e5-spike}"
mkdir -p inputs notices/linux
cp ../{buildroot-2025.02.1.tar.xz,v86-0.5.476.tgz,v86-meta.json,v86-attest.json,seabios.bin,vgabios.bin} inputs/
cp "$spike/dl/linux/linux-6.12.20.tar.xz" "$spike"/host-debs/*.deb inputs/
cp "$spike/linux-6.12.20/COPYING" notices/linux/
cp -r "$spike/linux-6.12.20/LICENSES" notices/linux/
cp ../{kernel.sh,image.sh,kernel.config,normalize.py,devices.py,init.sh} .
cp ../package/LICENSE notices/v86-LICENSE
for tool in cpio unzip; do
    cp "$spike/tools/usr/share/doc/$tool/copyright" "notices/ubuntu-$tool"
done
cp "$spike/dl/musl-compat-headers/queue.h" inputs/
(cd legal-info && sha256sum -c --quiet legal-info.sha256)
