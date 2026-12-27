"""What the Code tool did, next to Bash: uv run scripts/usage.py [--days N] [--by model]

Reads usage.jsonl, which holds sizes and times but no code, commands or output.
Tokens are not measured. Characters are the closest thing recorded.
"""

import argparse
import json
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median

DATA = Path.home() / ".claude/plugins/data"

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("--days", type=float, default=7)
parser.add_argument("--by", choices=["model", "language", "session"], help="split the table further")
parser.add_argument("--file", type=Path, action="append", help="default: every code-tool data folder")
args = parser.parse_args()

since = (datetime.now(timezone.utc) - timedelta(days=args.days)).isoformat()
files = args.file or sorted(DATA.glob("code-tool*/usage.jsonl"))
calls = [json.loads(line) for file in files for line in file.read_text().splitlines()]
calls = [call for call in calls if call["at"] >= since]
if not calls:
    raise SystemExit(f"No calls in the last {args.days:g} days in {[str(f) for f in files] or DATA}")


def per_call(rows, field):
    return median(row.get(field) or 0 for row in rows)


groups = defaultdict(list)
for call in calls:
    groups[call["tool"], str(call.get(args.by) or "-") if args.by else ""].append(call)

print(f"Last {args.days:g} days, {len({c['session'] for c in calls})} sessions. Medians per call.\n")
head = f"{'tool':6}{(args.by or ''):22}{'calls':>7}{'share':>7}{'ok':>6}"
print(head + f"{'written':>9}{'read':>8}{'total s':>9}{'check s':>9}")
for (tool, split), rows in sorted(groups.items()):
    ok = sum(row["outcome"] == "ok" for row in rows) / len(rows)
    print(
        f"{tool:6}{split[:21]:22}{len(rows):7}{len(rows) / len(calls):7.0%}{ok:6.0%}"
        f"{per_call(rows, 'codeChars'):9.0f}{per_call(rows, 'outputChars'):8.0f}"
        f"{per_call(rows, 'totalMs') / 1000:9.1f}"
        + (f"{per_call(rows, 'waitMs') / 1000:9.1f}" if tool == "Code" else f"{'-':>9}")
    )

code = [call for call in calls if call["tool"] == "Code"]
bash = [call for call in calls if call["tool"] == "Bash"]
inner = Counter()
for call in code:
    inner.update(call.get("innerCalls") or {})
prompts = len({(call["session"], call["prompt"]) for call in calls})
advised = Counter(call["advice"] for call in bash if call.get("advice"))

print(f"\nCalls per prompt: {len(calls) / prompts:.1f}")
print(f"Tool calls made inside Code: {sum(inner.values())} {dict(inner.most_common(6)) or ''}")
kept = sum(c.get("innerChars") or 0 for c in code)
print(f"Kept out of the conversation: {kept:,} characters those calls returned to the code")
print("  An upper bound on the gain: the model might have asked for less.")
print(f"Spent on permission checks: {sum(c.get('waitMs') or 0 for c in code) / 1000:.0f} s, dialogs included")
print(f"Did not end well: {dict(Counter(c['outcome'] for c in code if c['outcome'] != 'ok')) or 'none'}")
print(f"Bash that should have been Code: {dict(advised) or 'none'}")
