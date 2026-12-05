#!/bin/sh
port=/dev/console
case "$(uname -m)" in i?86) port=/dev/ttyS0;; esac
exec <"$port" >"$port" 2>&1
echo E5-initializing
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C TZ=UTC HOME=/root HISTFILE=/dev/null
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc
ln -snf /proc/self/fd /dev/fd
mount -t sysfs sysfs /sys
mkdir -p /tmp/work /mnt/case /root
mount -t tmpfs -o size=10m tmpfs /tmp
mkdir -p /tmp/work
mount -t 9p -o trans=virtio host9p /mnt/case 2>/dev/null || true
exec <"$port" >"$port" 2>&1
stty -echo
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=E5 GIT_AUTHOR_EMAIL=e5@example.invalid GIT_COMMITTER_NAME=E5 GIT_COMMITTER_EMAIL=e5@example.invalid
export GIT_AUTHOR_DATE=2001-01-01T00:00:00Z GIT_COMMITTER_DATE=2001-01-01T00:00:00Z GIT_TERMINAL_PROMPT=0
printf 'E5READY# '
while :; do
    if IFS= read -r line; then /bin/bash --noprofile --norc -c "$line"; else sleep 1; fi
done
