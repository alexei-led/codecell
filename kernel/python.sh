#!/bin/sh
# Starts the Python kernel: sh python.sh <arguments for python...>
# `uv run` would create a missing .venv or download a Python, so uv only looks for one.
found=$(uv python find --no-cache --no-python-downloads 2>/dev/null)
for python in "$found" "${VIRTUAL_ENV:-.venv}/bin/python" .venv/bin/python "$(command -v python3)"; do
  [ -x "$python" ] && break
done
[ -x "$python" ] || {
  echo "No Python found. Install uv (https://docs.astral.sh/uv/) or python3." >&2
  exit 127
}

bin=$(dirname "$python")
# As in an activated environment, its tools come first for child processes.
if [ -e "$bin/../pyvenv.cfg" ]; then
  bin=$(cd "$bin" && pwd)
  export PATH="$bin:$PATH" VIRTUAL_ENV="${bin%/bin}"
fi
exec "$python" -u "$@"
