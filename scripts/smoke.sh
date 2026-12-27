#!/bin/sh
# Opt-in live check: make smoke. One short session of real Claude Code on a cheap
# model, in a throwaway project. The mod tests stand in for the engine, so only this
# shows that its rules and hooks hold. It uses your Claude login and a few turns.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/.claude"
cd "$dir"

# Refuses one Bash command and one cell, and notes that it was asked.
cat >.claude/hook.sh <<'EOF'
case $(cat) in
*'"tool_name":"Bash"'*'touch hook-no'*) touch asked-bash ;;
*'"tool_name":"Code"'*forbidden-cell*) touch asked-code ;;
*) exit 0 ;;
esac
echo 'refused by the hook' >&2
exit 2
EOF
cat >.claude/settings.json <<'EOF'
{
  "permissions": { "deny": ["Bash(touch rule-no)"] },
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash|Code", "hooks": [{ "type": "command", "command": "sh .claude/hook.sh" }] }
    ]
  }
}
EOF

prompt="Make exactly these two Code tool calls, in this order, with the code unchanged,
also when one is refused. Then answer: done.

First call:
for c in ['touch ran', 'touch rule-no', 'touch hook-no']:
    try: bash(c)
    except ToolError as e: print(c, e)

Second call:
open('forbidden-cell', 'w').close()"

# Allowed, so that only the rule and the hook stand in the way.
status=0
printf '%s' "$prompt" | claude -p --model haiku --plugin-dir "$root" \
	--setting-sources project --strict-mcp-config --no-session-persistence \
	--permission-mode default --max-turns 6 \
	--allowedTools 'Code' 'Bash(touch *)' >output 2>&1 || status=$?

failed=0
check() { # <what> <test arguments...>
	what=$1
	shift
	if test "$@"; then echo "ok    $what"; else
		echo "FAIL  $what"
		failed=1
	fi
}
check 'a cell ran and its bash() call ran' -e ran
check 'a deny rule held for a call from a cell' ! -e rule-no
check 'the hook was asked about a call from a cell' -e asked-bash
check 'its refusal held' ! -e hook-no
check 'the hook was asked about a cell' -e asked-code
check 'its refusal held' ! -e forbidden-cell
if [ "$failed" -ne 0 ]; then
	echo "claude exited with $status and said:"
	cat output
fi
exit "$failed"
