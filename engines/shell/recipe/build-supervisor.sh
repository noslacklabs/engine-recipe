#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
"${E5_BUILD_DIR:-$HOME/e5-spike}/out-x86/host/bin/i686-linux-gcc" \
    -std=gnu11 -Os -Wall -Wextra -Werror -o b1-supervisor recipe/b1-supervisor.c
