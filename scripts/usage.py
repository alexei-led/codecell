"""What the Code tool did, next to Bash: uv run scripts/usage.py [--days N] [--by model]

Reads usage.jsonl, which holds sizes, times, names of tools and errors, and the project's
folder name, but no code, commands or output. Tokens are not measured. Characters are the
closest thing recorded. The Stats tab runs this with --json, and
`/codecell stats` with --by project.
"""

import argparse
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median

BIG = 10_000  # characters of one output


def load(data, files, days):
    files = files or sorted(Path(data).glob("codecell*/usage.jsonl"))
    since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    calls = []
    for file in files:
        for line in file.read_text(errors="replace").splitlines():
            try:
                call = json.loads(line)
            except json.JSONDecodeError:  # cut where an interrupted write ended
                continue
            if call.get("at", "") >= since:
                calls.append(call)
    return sorted(calls, key=lambda call: call["at"])


def per_call(rows, field):
    return median(row.get(field) or 0 for row in rows) if rows else 0


def total(rows, field):
    return sum(row.get(field) or 0 for row in rows)


def summary(calls):
    """What the pane and the report draw."""
    code = [call for call in calls if call["tool"] == "Code"]
    bash = [call for call in calls if call["tool"] == "Bash"]
    with_tools = [call for call in code if call.get("innerChars")]
    tools, chars = Counter(), Counter()
    days = defaultdict(lambda: [0, 0])
    for call in code:
        tools.update(call.get("innerCalls") or {})
        chars.update(call.get("innerCharsByTool") or {})
        day = days[call["at"][:10]]
        day[0] += 1
        day[1] += max(0, (call.get("innerChars") or 0) - (call.get("outputChars") or 0))

    def side(rows):
        return {
            "calls": len(rows),
            "ok": sum(row["outcome"] == "ok" for row in rows),
            "outputChars": per_call(rows, "outputChars"),
            "totalMs": per_call(rows, "totalMs"),
            # The model gets only the start of a very long output.
            "big": sum((row.get("fullChars") or row.get("outputChars") or 0) > BIG for row in rows),
        }

    failed = [call for call in code if call["outcome"] != "ok"]
    return {
        "code": side(code),
        "bash": side(bash),
        "ops": sum(tools.values()),
        "returned": total(with_tools, "innerChars"),
        "printed": total(with_tools, "outputChars"),
        "kept": sum(day[1] for day in days.values()),
        "days": [[day, *days[day]] for day in sorted(days)][-7:],
        "errors": Counter(call.get("errorKind") or call["outcome"] for call in failed).most_common(8),
        "tools": [[name, count, chars[name]] for name, count in tools.most_common(6)],
        "parallelSavedMs": total(code, "parallelSavedMs"),
        "waitMs": total(code, "waitMs"),
        "innerFailed": total(code, "innerFailed"),
        "denied": sum(call["outcome"] == "denied" for call in code),
        "timeouts": sum(call["outcome"] == "timeout" for call in code),
        "hints": sum(bool(call.get("isHinted")) for call in bash),
    }


def table(calls, by):
    groups = defaultdict(list)
    for call in calls:
        groups[call["tool"], str(call.get(by) or "-") if by else ""].append(call)
    head = f"{'tool':6}{(by or ''):22}{'calls':>7}{'share':>7}{'ok':>6}"
    yield head + f"{'written':>9}{'read':>8}{'total s':>9}{'check s':>9}"
    for (tool, split), rows in sorted(groups.items()):
        ok = sum(row["outcome"] == "ok" for row in rows) / len(rows)
        yield (
            f"{tool:6}{split[:21]:22}{len(rows):7}{len(rows) / len(calls):7.0%}{ok:6.0%}"
            f"{per_call(rows, 'codeChars'):9.0f}{per_call(rows, 'outputChars'):8.0f}"
            f"{per_call(rows, 'totalMs') / 1000:9.1f}"
            + (f"{per_call(rows, 'waitMs') / 1000:9.1f}" if tool == "Code" else f"{'-':>9}")
        )


def report(calls, days, by):
    found = summary(calls)
    sessions = len({call["session"] for call in calls})
    prompts = len({(call["session"], call.get("prompt")) for call in calls})
    yield f"Last {days:g} days, {sessions} sessions. Medians per call."
    yield ""
    yield from table(calls, by)
    yield ""
    yield f"Calls per prompt: {len(calls) / prompts:.1f}"
    used = {name: count for name, count, _ in found["tools"]}
    yield f"Tool calls made inside Code: {found['ops']} {used or ''}".rstrip()
    yield f"Tool calls in Code that failed or were refused: {found['innerFailed']}"
    yield f"Time saved by calls that ran side by side: {found['parallelSavedMs'] / 1000:.0f} s"
    yield f"Kept out of the conversation: {found['kept']:,} characters those calls returned to the code"
    yield "  An upper bound on the gain: the model might have asked for less."
    yield f"Spent on permission checks: {found['waitMs'] / 1000:.0f} s, dialogs included"
    covered, checked = total(calls, "innerCovered"), total(calls, "innerChecked")
    yield f"  In auto mode, {covered} tool calls in Code needed no check of their own, {checked} did"
    started = [call for call in calls if call.get("startMs")]
    yield f"Wait for an interpreter: {per_call(started, 'startMs'):.0f} ms"
    yield f"Did not end well: {dict(found['errors']) or 'none'}"
    yield f"Bash outputs over {BIG:,} characters: {found['bash']['big']}"
    advised = Counter(call["advice"] for call in calls if call.get("advice"))
    yield f"Bash that could have been Code: {dict(advised) or 'none'}, told {found['hints']} times"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=float, default=7)
    fields = ["model", "language", "mode", "session", "project", "version"]
    parser.add_argument("--by", choices=fields, help="split the table")
    parser.add_argument("--data", default=Path.home() / ".claude/plugins/data", help="the folder of plugin data")
    parser.add_argument("--file", type=Path, action="append", help="default: every codecell data folder")
    parser.add_argument("--json", action="store_true", help="the summary as one line of JSON")
    args = parser.parse_args()

    calls = load(args.data, args.file, args.days)
    if args.json:
        print(json.dumps(summary(calls)))
    elif not calls:
        sys.exit(f"No calls in the last {args.days:g} days under {args.data}")
    else:
        print("\n".join(report(calls, args.days, args.by)))


if __name__ == "__main__":
    main()
