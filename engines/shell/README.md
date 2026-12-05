# Linux shell engine: build recipe and corresponding source

The site grades Bash and Git exercises in a small x86 Linux guest that runs in the visitor's
browser on the [v86](https://github.com/copy/v86) emulator. This folder is the recipe for the
12 files the site serves for that engine, and release
[`shell-44cfba8e0e7b`](https://github.com/noslacklabs/engine-recipe/releases/tag/shell-44cfba8e0e7b)
of this repository holds the complete corresponding source of the free software inside them.

- Engine id `44cfba8e0e7b0f10497cbba661d28438a6da2c6283448a179fd1cbd5306c7d01`
- Assets id `68d6e08200e23a1a6c9a2c66aa25f961d1b905b4f553546311975ddd44c3a5b2`
- Served from `https://runpy.noslacklabs.com/engines/shell/<assets id>/`

## What the site serves

`expected.sha256` lists the 12 files and their SHA-256 hashes.

| File | What it is | Built from |
| --- | --- | --- |
| `b1-bzImage` | Linux 6.12.20 kernel | Linux source, `recipe/limit-kernel.py` (kernel changes), `recipe/kernel.config`, `recipe/kernel.sh` |
| `b1-initrd.gz` | Root filesystem: Bash, BusyBox, GNU tools, Git, jq and the case supervisor | Buildroot 2025.02.1 with `recipe/x86.defconfig` and `recipe/buildroot.config`, `recipe/b1-supervisor.c`, packaging scripts in `recipe/` |
| `b1-v86.wasm`, `b1-deterministic-v86.mjs` | v86 0.5.476 emulator | the npm package, patched by `recipe/bound-wasm.mjs` and `recipe/deterministic-profile.mjs` |
| `seabios.bin`, `vgabios.bin` | SeaBIOS and SeaVGABIOS 1.16.2 | unmodified binaries from v86 commit `9457e7a2`, built from SeaBIOS rel-1.16.2 |
| `b1-assets.mjs`, `b1-case-worker.mjs`, `b1-machine.mjs`, `b1-part.mjs`, `b1-wire.mjs`, `recipe/restore-pages.mjs` | NoSlack Labs' JavaScript host for the guest | served as they are in `dist/` |

## Components and licences

| Component | Version | Licence |
| --- | --- | --- |
| Linux | 6.12.20 | GPL-2.0-only WITH Linux-syscall-note |
| BusyBox | 1.37.0 | GPL-2.0-only (bzip2-1.0.4 for its bzip2 code) |
| Git | 2.48.1 | GPL-2.0-only, some parts LGPL-2.1-or-later |
| GNU Bash | 5.2.37 | GPL-3.0-or-later |
| GNU Readline | 8.2 | GPL-3.0-or-later |
| GNU coreutils | 9.5 | GPL-3.0-or-later |
| GNU awk | 5.3.1 | GPL-3.0-or-later |
| GNU grep | 3.11 | GPL-3.0-or-later |
| GNU sed | 4.9 | GPL-3.0-or-later |
| GNU findutils | 4.10.0 | GPL-3.0-or-later |
| GCC runtime libraries (libgcc_s, libstdc++, libatomic, libgomp) | 13.3.0 | GPL-3.0-or-later WITH GCC-exception-3.1 |
| musl libc | 1.2.5 | MIT |
| ncurses | 6.4-20230603 | X11-style (MIT) |
| zlib | 1.3.1 | Zlib |
| jq | 1.7.1 | MIT; ICU (decNumber); CC-BY-3.0 (documentation) |
| Oniguruma | 6.9.9 | BSD-2-Clause |
| SeaBIOS, SeaVGABIOS | 1.16.2 | LGPL-3.0-only |
| v86 | 0.5.476 (commit `9457e7a2f6890f3133bb6ac0f749e588f63c4c36`) | BSD-2-Clause |
| Buildroot (build system) | 2025.02.1 | GPL-2.0-or-later |

`base/NOTICES.txt` holds every licence and notice file of these components (Buildroot's
`legal-info` plus Linux, GCC, musl, SeaBIOS and v86).

## Corresponding source

Release `shell-44cfba8e0e7b` holds 77 files: each source archive and patch the build used.
Each file is named by its path with `/` replaced by `__`, for example
`legal-info__sources__bash-5.2.37__bash-5.2.37.tar.gz`. `SOURCE-ASSETS.tsv` lists all 80 build
inputs with their SHA-256 and size. Three of them are fetched from their publishers instead,
because they are prebuilt tools used only while building: the Bootlin i686 musl toolchain and
Ubuntu's `cpio` and `unzip` packages. The guest's runtime files from that toolchain are musl and
GCC's runtime libraries, whose sources (`sources__musl-1.2.5.tar.gz`,
`sources__gcc-13.3.0.tar.xz`) are in the release.

```bash
engines/shell/fetch-sources.sh ~/e5-inputs
```

downloads everything into `~/e5-inputs` in the layout the rebuild expects and checks every
file against `base/SOURCES.sha256`.

If a link here stops working, write to feedback@noslacklabs.com and we will send you the
complete corresponding source.

## Rebuild

Requirements, inputs and phases are in `rebuild/README.md` (Linux or WSL2, a normal user, user
and mount namespaces). From the root of this repository:

```bash
engines/shell/fetch-sources.sh ~/e5-inputs
engines/shell/rebuild/rebuild.sh /tmp/e5-out
(cd /tmp/e5-out && sha256sum -c "$OLDPWD/engines/shell/expected.sha256")
```

The rebuild reproduced all 12 files byte for byte (294.5 s on the maintainers' machine,
2026-12-05). Inside its private mount namespace it bind-mounts the work directory at the path
of the original build (`/home/sushant/e5-spike`), so the rebuilt files match the served bytes.

## Layout

```
README.md            this file
expected.sha256      hashes of the 12 served files
SOURCE-ASSETS.tsv    every build input: path, SHA-256, size, release asset or upstream URL
fetch-sources.sh     download and check the inputs
RECIPE.sha256        index of the recipe files and inputs
recipe/              build scripts, configurations, kernel changes and the supervisor source
rebuild/             standalone rootless rebuild
dist/                the JavaScript host modules, served as they are
base/                BUILD-INFO.json, UPSTREAM.json, SOURCES.sha256, NOTICES.txt
```

## Licence of the files in this folder

The build scripts and configurations in `recipe/` and `rebuild/` are distributed under the
GNU General Public License, version 2 or later, like the rest of this repository. The kernel
changes that `recipe/limit-kernel.py` applies are under GPL-2.0-only, like Linux.
`recipe/b1-supervisor.c` and the JavaScript host modules in `dist/` are NoSlack Labs' own
programs. They are separate from the GPL components they run beside, and are included so that
the rebuild produces every served file.
