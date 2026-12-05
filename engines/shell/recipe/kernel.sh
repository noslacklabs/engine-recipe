#!/usr/bin/env bash
set -eu
spike="$HOME/e5-spike"
src="$spike/buildroot-2025.02.1"
saved=$(pwd)
export TMPDIR="$spike/tmp" BR2_DL_DIR="$spike/dl" HOME="$spike/home"
export PATH="$spike/tools/usr/bin:$spike/tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1743465600
export KBUILD_BUILD_TIMESTAMP='2025-04-01 00:00:00 UTC' KBUILD_BUILD_USER=e5 KBUILD_BUILD_HOST=build KBUILD_BUILD_VERSION=1
cp "$spike/x86.defconfig" "$spike/kernel.defconfig"
printf '%s\n' BR2_LINUX_KERNEL=y BR2_LINUX_KERNEL_USE_DEFCONFIG=y 'BR2_LINUX_KERNEL_DEFCONFIG="i386"' >>"$spike/kernel.defconfig"
cd "$src"
make -j1 O="$spike/out-k" BR2_DEFCONFIG="$spike/kernel.defconfig" defconfig
make -j1 O="$spike/out-k" linux-source
test -e "$spike/dl/linux/linux-6.12.20.tar.xz"
cd "$spike"
test -d linux-6.12.20 || tar xf dl/linux/linux-6.12.20.tar.xz
cd linux-6.12.20
export ARCH=i386 CROSS_COMPILE="$spike/out-x86/host/bin/i686-linux-"
k="$spike/kernel-out"
mkdir -p "$k"
make -j4 O="$k" tinyconfig
c=("$PWD/scripts/config" --file "$k/.config")
for opt in PRINTK TTY SERIAL_8250 SERIAL_8250_CONSOLE SERIAL_CORE_CONSOLE BINFMT_ELF BINFMT_SCRIPT BLK_DEV_INITRD RD_GZIP DEVTMPFS DEVTMPFS_MOUNT PROC_FS SYSFS TMPFS SHMEM FUTEX POSIX_TIMERS COMPAT_32BIT_TIME MULTIUSER FILE_LOCKING FHANDLE EPOLL SIGNALFD EVENTFD TIMERFD INOTIFY_USER SYSCTL PCI PCI_GOANY VIRTIO_MENU VIRTIO VIRTIO_PCI VIRTIO_PCI_LEGACY NET NET_9P NET_9P_VIRTIO 9P_FS UNIX UNIX98_PTYS CGROUPS CGROUP_PIDS CGROUP_SCHED MEMCG NAMESPACES PID_NS IPC_NS UTS_NS SECCOMP SECCOMP_FILTER HIGH_RES_TIMERS CC_OPTIMIZE_FOR_SIZE; do "${c[@]}" -e "$opt"; done
"${c[@]}" -d MODULES -d SMP -d INET -d IPV6 -d WLAN -d WIRELESS -d RANDOMIZE_BASE -d KERNEL_XZ -e KERNEL_GZIP
make -j4 O="$k" olddefconfig
make -j4 O="$k" bzImage
cp "$k/arch/x86/boot/bzImage" "$saved/e5-bzImage"
cp "$k/.config" "$saved/kernel.config"
sha256sum "$saved/e5-bzImage" "$saved/kernel.config"

