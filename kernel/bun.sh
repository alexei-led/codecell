#!/bin/sh
# Starts the Bun kernel: sh bun.sh <bun command...>
# Replies go to fd 3 and requests come from fd 4, so that whatever a cell or its
# child processes print lands in a file and never in the protocol.
command -v "$1" >/dev/null || { echo "$1: command not found" >&2; exit 127; }
out=$(mktemp "${TMPDIR:-/tmp}/codecell-output-XXXXXX") || exit 1 # start.sh deletes its folder
exec 3>&1 4<&0 </dev/null >>"$out" 2>&1
CODECELL_OUTPUT=$out exec "$@"
