#!/bin/sh
# Runs the usage report: /bin/sh stats.sh <project> <script> [arguments...]
#
# The pane and the command ask no permission, so as probe.sh this runs nothing that
# belongs to the project: it starts from /, and skips a Python in the project or in
# the active virtual environment. -I and -S keep their packages out.
project=$1
shift
cd / || exit 1

# The folder a path names with every link followed, so two spellings of it match.
physical() {
	(cd -P "$1" 2>/dev/null && pwd -P)
}

active=
[ -z "${VIRTUAL_ENV:-}" ] || active=$(physical "$VIRTUAL_ENV")
# A session in the home folder, or in /, has everything of yours under it.
inside=
[ -z "$project" ] || inside=$(physical "$project")
[ -z "${HOME:-}" ] || [ "$inside" != "$(physical "$HOME")" ] || inside=

outside() {
	case $(physical "${1%/*}")/ in
	"${active:-//}"/* | "${inside:-//}"/*) return 1 ;;
	esac
}

# Not `command -v`: it gives only the first one on PATH.
IFS=:
for dir in $PATH; do
	case $dir in
	/*) [ -x "$dir/python3" ] && outside "$dir/python3" && exec "$dir/python3" -I -S "$@" ;;
	esac
done
unset IFS

# Only a Python that uv itself installed: to look at any other, uv would run it.
uv=$(command -v uv) && outside "$uv" &&
	python=$("$uv" python find --system --managed-python --no-config --no-python-downloads 2>/dev/null) &&
	outside "$python" && exec "$python" -I -S "$@"
echo "No python3 outside the project. Install python3 or uv." >&2
exit 127
