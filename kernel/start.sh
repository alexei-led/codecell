#!/bin/sh
# Runs an interpreter and cleans up after it: sh start.sh <command...>
# Its temporary files go to a folder of its own, codecell.<random>, deleted at the
# end. Programs that the code left running are stopped.
temp=${TMPDIR:-/tmp}

# What a crash left. By age, since a process ID proves nothing in a sandbox. A folder
# in use is younger: the interpreter touches it at each cell.
find "$temp/" -maxdepth 1 -type d -user "$(id -u)" -name 'codecell.??????' -mtime +2 \
	-exec rm -rf {} + 2>/dev/null

TMPDIR=$(mktemp -d "$temp/codecell.XXXXXX") || exit 1
export TMPDIR

# A process group of its own, so that all of it can be stopped.
exec 3<&0
if command -v setsid >/dev/null; then
	setsid "$@" <&3 3<&- &
else
	set -m
	"$@" <&3 3<&- &
fi
group=$!
# From here on only the cell's output goes there, not what the shell says about jobs.
exec 3<&- 4>&2 2>/dev/null

stop() { kill -s "$1" -- "-$group" 2>/dev/null; }
trap 'stop TERM' TERM INT HUP
wait "$group"
status=$?
if stop TERM; then
	sleep 0.2
	stop KILL
fi
# What a cell printed before its interpreter died, which only this file still has.
# lastWords() in kernel.ts reads it.
(
	for file in "$TMPDIR"/codecell-output-*; do
		[ -s "$file" ] || continue
		echo "--- printed ---"
		tail -c 8000 "$file"
	done
) >&4
rm -rf "$TMPDIR"
exit "$status"
