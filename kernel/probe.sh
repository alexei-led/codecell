#!/bin/sh
# Versions of what the mod runs, for the pane: /bin/sh probe.sh <project> [bun]
#
# Opening the pane asks no permission, so this runs nothing that belongs to the
# project. It uses only what the shell has built in, so PATH cannot choose its
# helpers. It starts from /, skips a program that is in the project or in the
# active virtual environment, and reads a virtual environment's version from its
# pyvenv.cfg instead of running its Python. The second argument asks for Bun: the
# mod leaves it out for a `bun` command of the user's own, which it does not run.
project=$1
cd / || exit 1
nl='
'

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

# A line "<name> <version>", "<name> skipped", or none when there is no such program.
report() {
	found=$(command -v "$1" 2>/dev/null) || return 0
	case $(physical "${found%/*}")/ in
	"${active:-//}"/* | "${inside:-//}"/*) echo "$1 skipped" && return ;;
	esac
	said=$("$found" --version 2>/dev/null </dev/null)
	echo "$1 ${said%%"$nl"*}"
}

report uv
[ -z "${2:-}" ] || report "$2"

# As uv looks: the active environment, else .venv here or in a folder above.
venv=${VIRTUAL_ENV:-}
folder=$project
while [ -z "$venv" ] && [ -n "$folder" ] && [ "$folder" != / ]; do
	[ -r "$folder/.venv/pyvenv.cfg" ] && venv=$folder/.venv
	folder=${folder%/*}
done

if [ -n "$venv" ] && [ -r "$venv/pyvenv.cfg" ]; then
	# uv writes version_info, the venv module version.
	version=
	while IFS=' =' read -r key value || [ -n "$key" ]; do
		case $key in
		version | version_info) version=$value && break ;;
		esac
	done <"$venv/pyvenv.cfg"
	echo "venv $version"
elif [ -r "$project/.python-version" ]; then
	read -r pin <"$project/.python-version"
	echo "pin $pin"
else
	report python3
fi
exit 0
