#!/bin/sh
# Runs an interpreter and cleans up after it: sh start.sh <command...>
# Its temporary files go to a folder of its own, code-tool.<pid>.<random>, deleted at
# the end. Programs that the code left running are stopped.
temp=${TMPDIR:-/tmp}

# What an earlier crash left. Only "No such process" proves that nobody uses it: in a
# sandbox, kill also fails for live processes.
for left in "$temp"/code-tool.*.*; do
  owner=${left##*/code-tool.}
  owner=${owner%%.*}
  case $owner in '' | *[!0-9]*) continue ;; esac
  case $(LC_ALL=C kill -0 "$owner" 2>&1) in *"No such process"*) rm -rf "$left" ;; esac
done

TMPDIR=$(mktemp -d "$temp/code-tool.$$.XXXXXX") || exit 1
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
exec 3<&-

stop() { kill -s "$1" -- "-$group" 2>/dev/null; }
trap 'stop TERM' TERM INT HUP
wait "$group"
status=$?
if stop TERM; then
  sleep 0.2
  stop KILL
fi
rm -rf "$TMPDIR"
exit "$status"
