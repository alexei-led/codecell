#!/bin/sh
# Opt-in live check: make smoke. Two short sessions of real Claude Code on a cheap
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
*'"tool_name":"mcp__codecell__Code"'*forbidden-cell*) touch asked-code ;;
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
      { "matcher": "Bash|mcp__codecell__Code", "hooks": [{ "type": "command", "command": "sh .claude/hook.sh" }] }
    ]
  }
}
EOF

prompt="Make exactly these three Code tool calls, in this order, with the code unchanged,
also when one is refused. Then answer: done.

First call:
for c in ['touch ran', 'touch rule-no', 'touch hook-no']:
    try: bash(c)
    except ToolError as e: print(c, e)

Second call:
open('forbidden-cell', 'w').close()

Third call:
open('text', 'w').write('one\\ntwo\\n')
edit('text', [('one', 'ONE'), ('two', 'TWO')])
if bash('false', check=False).code == 1: bash('touch code-1')
if len(bash('seq 1 20000').splitlines()) == 20000: bash('touch whole')
if bash(\"echo note >&2; echo '{}'\").json() == {}: bash('touch json')"

# Allowed, so that only the rule and the hook stand in the way.
status=0
printf '%s' "$prompt" | claude -p --model haiku --plugin-dir "$root" \
	--setting-sources project --strict-mcp-config --no-session-persistence \
	--permission-mode default --max-turns 6 \
	--allowedTools 'mcp__codecell__Code' 'Edit' 'Read' 'Bash(touch *)' 'Bash(false)' 'Bash(seq *)' 'Bash(echo *)' >output 2>&1 || status=$?

# A subagent: its rules, its variables, and a job that ends after its turn. Without
# session persistence a finished subagent has no transcript, and nothing can wake it.
prompt="1. Start one subagent (Agent tool, general-purpose, run_in_background false) with exactly this
prompt: \"Make these Code calls, language python, code unchanged, also when one fails.
Call 1: x = 'kept'
Call 2: open('sub-' + x, 'w').close(); bash('touch rule-no')
Call 3, with background true: import time; time.sleep(5); bash('touch sub-job'); print('job output')
Then end your turn at once with the answer STARTED. When a message brings the output of the job,
make one more Code call: open('sub-woken', 'w').close()\"
2. Then make one Code call yourself: import time; time.sleep(20)
3. Answer: done."
printf '%s' "$prompt" | claude -p --model haiku --plugin-dir "$root" \
	--setting-sources project --strict-mcp-config \
	--permission-mode default --max-turns 8 \
	--allowedTools 'Agent' 'mcp__codecell__Code' 'Bash(touch *)' >>output 2>&1 || status=$?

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
check 'edit() made both changes' "$(cat text 2>/dev/null | tr -d '\n')" = ONETWO
check 'a failed command gave its exit code' -e code-1
check 'the code got the whole of a long output' -e whole
check 'json() read an output with stderr in it' -e json
check 'a subagent had the tool and kept its variables' -e sub-kept
check 'its background job ran, after its turn' -e sub-job
check 'the output of the job woke it' -e sub-woken
if [ "$failed" -ne 0 ]; then
	echo "claude exited with $status and said:"
	cat output
fi
exit "$failed"
