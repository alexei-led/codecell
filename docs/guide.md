# Guide

## What code can call

| Python | TypeScript | Does |
| --- | --- | --- |
| `bash("git status")` | `await bash("git status")` | Claude Code's Bash tool |
| `tool("Read", file_path=p)` | `await tool("Read", { file_path: p })` | Any other tool, MCP tools too |
| `jobs()`, `stop("job1")` | `await jobs()`, `await stop("job1")` | Background jobs |

- A call returns the text that the model would read. `.data` holds the structured result.
- A refused or failed call raises `ToolError`.
- Code cannot start another `Code` call.
- The last expression is printed. In Python it is the `repr`, so use `print()` for text.
- Printed output over 30,000 bytes is cut in the middle.
- `bash()` gives the code the whole output, also when it is long. Claude Code cuts it only for the model.
- The `Read` text has line numbers. `.data["file"]["content"]` has the file as it is.

## One step, one call

Write the whole step in one call. Print only what the model needs. Keep the data in variables for the next call.

```python
rows = [json.loads(l) for l in open("events.jsonl")]  # stays in the interpreter
collections.Counter(r["route"] for r in rows).most_common(5)
```

## Parallel calls

One `bash()` call took about 270 ms on one test machine, because the permission rules and the hooks run. A direct `subprocess` took 8 ms. But no permission rule, hook or classifier sees a direct subprocess. Only the sandbox limits it.

So use `bash()`, and run independent calls in parallel:

```python
from concurrent.futures import ThreadPoolExecutor

with ThreadPoolExecutor(8) as pool:
    outs = list(pool.map(bash, commands))
```

```ts
const outs = await Promise.all(commands.map(c => bash(c)))
```

Libraries that start processes (plumbum, sh, execa, dax, zx, `Bun.$`) bypass the rules in the same way. We do not recommend them.

## Background jobs

Set `background: true`. The call returns at once. A message brings the output when the job ends.

- A job has a new interpreter. It has no variables from your session.
- Esc does not stop it. The time limit, `/code-tool` and `stop()` do.
- It ends with the session or a reload of the mod, and so do the programs that it started.
- Only the main conversation can start one.

## What you see

Under each result, one dim line: `py · 0.8 s · 2 calls · 38k chars stayed in the code`. "Stayed in the code" counts what tool calls returned to the code. It is the most that the tool can have saved, not a measured saving.

A call that runs more than 3 seconds shows its time and its latest tool call:

<img alt="A running Code call shows 00:06, 2 calls, Bash wc. A line by the prompt shows the call and one background job." src="assets/screen-running.png" width="840">

<!-- Screenshot: a Python Code call that runs bash('wc -l ...') and time.sleep(4) for each file in logs/. Under the code: "running 00:06, 2 calls, Bash wc". The line by the prompt reads "code: py 00:06, 1 job 00:14". -->

While a long call or a background job runs, a line by the prompt shows it: `code: py 00:42 · 1 job 02:10`. When all is normal and nothing runs, there is no line.

A line with ⚠ means a problem: a call was refused, crashed or reached its time limit. It goes with your next prompt:

<img alt="A refused bash('rm build/old.log') raises ToolError. The dim line and the status line both say refused: Bash rm." src="assets/screen-refused.png" width="840">

<!-- Screenshot: Python code calls bash('rm build/old.log') in a try block. The output is "ToolError Bash: Permission to use Bash with command rm build/old.log has been denied." The dim line reads "py, 0.0 s, 1 call, refused: Bash rm". The status line reads "code-tool: refused: Bash rm". -->

`/code-tool` opens a pane, also while Claude works:

<img alt="The /code-tool pane lists the running call and a background job with stop buttons, session counts, last calls and settings." src="assets/screen-pane.png" width="840">

<!-- Screenshot of the pane, four sections. "now": a Python call running 00:08 with 2 calls and a stop button; job1 running 00:16 with buttons "1 stop" and "copy output path" and the first line of its code. "this session": Code 1, Bash 0, Code share 100%, 13k chars stayed in the code, 0 s waiting for checks. "last calls": one successful call. "setup": sandbox on, steering deny, limits 120 s, asked 600 s, background 3600 s. -->

| Key | Action |
| --- | --- |
| `s` | Stop the running call |
| `1` to `9` | Stop that background job. Claude learns it with your next prompt, and no turn starts. |
| `r` | Reset the idle interpreters (asks first) |
| `esc` | Close |

If the pane has no focus, press `ctrl+x tab` for the keys.

## Libraries

Use the standard library first. The [skill](../skills/code-patterns/SKILL.md) holds a tested list of one-line idioms.

| Library | Language | Add it when |
| --- | --- | --- |
| `pyyaml` | Python | You read YAML. The standard library has no YAML parser. |
| `beautifulsoup4` | Python | You extract text or links from HTML. |
| `duckdb` | Python | You run SQL over many CSV, JSON or SQLite files. It is large (about 49 MB). |
| `csv-parse` | TypeScript | You read CSV with quoted fields. Bun has no CSV parser. |
| `linkedom` | TypeScript | You parse HTML. |

These have no need in most scripts: pandas, polars, httpx, rich, yaml (JS), zx. Bun has YAML, TOML, JSONL, glob and fetch built in.

### Make a library available

The mod installs nothing. A script can import what its environment has.

1. In a project, add it to the project: `uv add --dev pyyaml`, or `bun add csv-parse`.
2. Without a project environment, make one for Python and point the `python` option to it:

   ```sh
   uv venv ~/.venvs/code-tool
   uv pip install --python ~/.venvs/code-tool pyyaml beautifulsoup4
   ```

   Set `python` to the absolute path of `.venvs/code-tool/bin/python` in your home folder.

A set `python` option replaces the environment of the project in every session. Libraries for TypeScript must come from the `node_modules` of the project.

## Project helpers

Project code imports with no setup: the project's package, its dependencies and local modules. Loose modules resolve from the session's working folder.

```python
from tools.db import q
```

```ts
import { q } from "./lib/db"
```

Claude does not know your helpers. [Name them in `AGENTS.md`](for-agents.md#name-your-project-helpers).
