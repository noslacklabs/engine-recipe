# Standalone rebuild for the Linux shell engine (E5)

## Standalone rebuild

`engines/shell/rebuild/rebuild.sh <out-dir>` performs a clean, rootless, offline-safe source rebuild of all 12 `shell` engine files pinned in `engines.yaml` from the committed recipe files and pinned upstream archives.

### What it needs

- **Host environment**: Linux or WSL2 (`Ubuntu` default distro on Windows) running as a normal user (no `sudo` or `apt-get install`), with `bash`, `python3`, `node` (>= 20), `make`, `gcc`, `g++`, `dpkg-deb`, `tar`, `xz`, `gzip`, `rsync`, `bc`, `flex`, `bison`, and `unshare` (user + mount namespaces enabled).
- **Input cache (`E5_INPUTS_DIR`, default `~/e5-inputs`)**: Holds the archives listed in `engines/shell/recipe/upstream.json` and `engines/shell/base/SOURCES.sha256` (`buildroot-2025.02.1.tar.xz`, `linux-6.12.20.tar.xz`, `v86-0.5.476.tgz`, `v86-9457e7a2.tar.gz`, `seabios-1.16.2.tar.gz`, `gcc-13.3.0.tar.xz`, `musl-1.2.5.tar.gz`, `cpio_2.15+dfsg-1ubuntu2.1_amd64.deb`, `unzip_6.0-28ubuntu4.1_amd64.deb`, `queue.h`, `seabios.bin`, `vgabios.bin`, and the Buildroot `legal-info/{sources,host-sources}` tarballs). Any missing `upstream.json` entry is fetched from its pinned URL; every archive is verified by SHA-256 before use, and Buildroot runs with `wget`/`curl` disabled and `BR2_DL_DIR` pre-populated.

### What runs

1. **Inputs (`prepare-inputs.py`)**: Verifies SHA-256 of all pinned archives, restores Buildroot's `BR2_DL_DIR`, and extracts the pinned Ubuntu `cpio` (`2.15`) and `unzip` (`6.0`) `.deb` tools into an ephemeral temp workspace under `/tmp`.
2. **Buildroot + rootfs (`x86.defconfig`, `init.sh`, `devices.py`, `normalize.py`)**: Inside a rootless `unshare -r -m --propagation private` mount namespace (bind-mounting the ephemeral `out-x86` directory at `/home/sushant/e5-spike` without touching any host tree, then dropping back to the caller UID/GID via a nested user namespace), builds Buildroot `2025.02.1`, normalizes `/etc/shells` to the pinned order (`/bin/ash`, `/bin/sh`, `/bin/bash` — Buildroot appends entries in install order without sorting), and packages the deterministic cpio rootfs `x86-initrd-onig.gz`.
3. **Kernel (`limit-kernel.py`, `kernel.config`)**: Inside the same private mount namespace with an ephemeral bind mount at `/opt`, patches Linux `6.12.20` and builds `b1-bzImage`.
4. **Supervisor & overlay (`b1-supervisor.c`, `guest-overlay.py`)**: Compiles `b1-supervisor` against the freshly built musl cross-toolchain, appends the deterministic init/supervisor cpio overlay, and sets the RFC 1952 gzip OS header byte (offset 9) to `0xff` (matching the pinned Windows Python `guest-overlay.py` run rather than Linux zlib's `0x03`) to produce `b1-initrd.gz`.
5. **v86, BIOS & JS (`bound-wasm.mjs`, `deterministic-profile.mjs`, `dist/*.mjs`)**: Patches `v86.wasm` and `libv86.mjs` from `v86-0.5.476.tgz`, extracts `seabios.bin` and `vgabios.bin` from `v86-9457e7a2.tar.gz`, and copies the hand-written JS modules into `<out-dir>`.
