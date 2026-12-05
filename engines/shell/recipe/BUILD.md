# E5 x86 private build recipe

Profile C retains VGA. The discarded serial-only comparison in `serial-profile.mjs` needs an empty-bus mapping at 0xA0000–0xBFFFF when removing the card. v86 still dispatches accesses there through its MMIO table.

The incremental build uses the saved WSL x86 tree at `~/e5-spike`. In this folder run `bash prepare.sh`, then `bash collect.sh` in WSL. The Buildroot targets use four jobs. Switching jq from the regex-disabled build requires cleaning its object directory. The comparison image is produced by the same sorted, fixed-epoch cpio pipeline as the Phase A image. The local pin/export step uses `python source-info.py` and `node pin.mjs`.

For a fresh build, extract the pinned Buildroot distribution in a Linux filesystem. Put the two privately extracted host-tool debs on PATH. Feed Buildroot `x86.defconfig`, restore its download cache from the source archives listed in SOURCES.sha256, then run `make -j4`. The full target-package configuration is in `buildroot.config`. The kernel uses the independent Linux 6.12.20 archive, the x86 toolchain, the effective `kernel.config`, and the fixed build environment in `kernel.sh`. The package patches are carried by Buildroot and in the corresponding legal-info source directories. The image packaging sequence is in `image.sh`, `devices.py` and `normalize.py`; its clean staging tree must preserve executable bits, symlinks and hardlinks.

For the JavaScript and WASM bytes, extract `package/build/libv86.mjs` and `package/build/v86.wasm` from the pinned npm archive. The two BIOS blobs match both the cached inputs and the pinned v86 source tree. That tree's firmware build script selects SeaBIOS rel-1.16.2 for both blobs. The source archive, shipped config, firmware licences and emulator third-party notices are included.

Bootlin's release-specific CSV and README identify the sources of the toolchain runtime files in the image. The dynamic loader and libc are musl 1.2.5 (MIT). Libatomic, libgcc_s, libgomp and libstdc++ come from GCC 13.3.0 (GPLv3 with the GCC Runtime Library Exception). The libstdc++ GDB printer is also included with its source header. The toolchain itself is an immutable prebuilt build input. Bootlin publishes component sources and the release's reproduction instructions separately. The binary archive matches its official SHA-256. The separate Buildroot and toolchain material supplements Buildroot's two legal-info warnings. An independent rebuild is a release check.


## Private Step 2 offline build

From the spike directory run `wsl sh recipe/build-supervisor.sh`, `python recipe/guest-overlay.py`,
`node recipe/bound-wasm.mjs` and `node recipe/deterministic-profile.mjs`.
To build the instrumented guest kernel run `wsl -u root unshare --mount --propagation private bash recipe/build-limit-kernel.sh /home/sushant/e5-spike/out-x86/host/bin`.
The temporary Linux filesystem lives at a private mount under the spike during the build. Its /opt alias is local to the mount namespace.
The kernel reports resource denials at their enforcement sites on a reserved guest I/O port. The VM worker registers that port before boot.
The 192 MiB WebAssembly memory maximum lives in the module declaration. The JIT table is fixed at 1,924 entries.
The boot asset byte lengths and SHA-256 pins are in `b1-assets.mjs`.

`node b1-export.mjs` checks the reviewed private `b1-step2.lock.json` during staging and publishes the local directory by rename.
`node check-step2.mjs` verifies the resulting files, recipe inventory, transfer budgets, negative controls and disconnected guest.
The base provenance under `base/` belongs to the accepted Step 1 image. The top-level recipe index covers the Step 2 overlay and kernel changes.
`node b1-export.mjs --record` creates a new lock exclusively for an intentional change of inputs.
