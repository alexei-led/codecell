#!/bin/sh
# Says which Python the kernel would find, without running anything that the
# project holds: sh runtimes.sh <project folder>
# The version of a project environment is read from its pyvenv.cfg.
cfg=${VIRTUAL_ENV:-$1/.venv}/pyvenv.cfg
if [ -r "$cfg" ]; then
	version=$(sed -n 's/^version[_info]* *= *\([0-9]*\.[0-9]*\.[0-9]*\).*/\1/p' "$cfg" | head -n 1)
	echo "Python $version, the project's environment"
	exit
fi
cd / || exit 1
python=$(uv python find --no-cache --no-python-downloads 2>/dev/null) ||
	python=$(command -v python3) || exit 127
exec "$python" --version
