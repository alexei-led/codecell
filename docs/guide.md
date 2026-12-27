# Guide

## What code can call

| Python                      | TypeScript                             | Does                          |
| --------------------------- | -------------------------------------- | ----------------------------- |
| `bash("git status")`        | `await bash("git status")`             | Claude Code's Bash tool       |
| `tool("Read", file_path=p)` | `await tool("Read", { file_path: p })` | Any other tool, MCP tools too |
| `jobs()`, `stop("job1")`    | `await jobs()`, `await stop("job1")`   | Background jobs               |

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
const outs = await Promise.all(commands.map((c) => bash(c)));
```

Libraries that start processes (plumbum, sh, execa, dax, zx, `Bun.$`) bypass the rules in the same way. We do not recommend them.

## Background jobs

Set `background: true`. The call returns at once. A message brings the output when the job ends.

- A job has a new interpreter. It has no variables from your session.
- Esc does not stop it. The time limit, `/codecell` and `stop()` do.
- It ends with the session, with `/clear`, `/resume` or a reload of the mod, and so do the programs that it started. A program that starts its own session goes on. After a reload, Claude learns which jobs ended.
- If a hook refuses the message, Claude learns only that the job ended. You find the output in the pane.
- `claude -p` ends after the answer, and a job ends with it. Use a normal call there.
- Only the main conversation can start one.

## What you see

Each call is a card. The title says what the code does, in the words of Claude.

| State   | The card shows                                                                                                              |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| Running | the first 8 lines of code, and after 3 seconds the time and the latest tool call                                            |
| Done    | the output and one dim line: `0.8 s · 2 calls · 38k chars stayed in the code`                                               |
| Failed  | a red frame and the end of the output. For Python also the code around the failing line; a TypeScript error quotes the line |

How to open a card:

| Layout                             | Click `▸`                                    | `Ctrl+O`                                                 |
| ---------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| Fullscreen (`"tui": "fullscreen"`) | opens and folds that card                    | opens all cards, if `verbose` is off                     |
| Other                              | not possible: the terminal reports no clicks | opens all cards. With `verbose` on, they are always open |

"Stayed in the code" counts what tool calls returned to the code. It is the most that the tool can have saved, not a measured saving.

<img alt="A running card shows 8 lines of code and: running 00:06, 2 calls, Bash wc. The row by the prompt shows the call, one background job and a Code button." src="assets/screen-running.png" width="840">

<!-- Screenshot: a card with a title and a Python call that runs bash('wc -l ...') and time.sleep(4) for each file in logs/. Under the code: "running 00:06, 2 calls, Bash wc". The row by the prompt reads "py 00:06, 2 calls, 1 job 00:13" with the button "Code". -->

### The row by the prompt

The row appears for a long call, a background job or a problem, and only then. A problem is a call that was refused, crashed or reached its time limit. It stays until your next prompt, or until you press `dismiss`. A click on the row opens the pane.

<img alt="The code tried bash('rm build/old.log'). The card and the row by the prompt say refused: Bash rm. The row has the buttons Code and dismiss." src="assets/screen-refused.png" width="840">

<!-- Screenshot: Python code calls bash('rm build/old.log') in a try block. The output is "Bash: Permission to use Bash with command rm build/old.log has been denied." The dim line reads "0.0 s, refused: Bash rm". The row by the prompt reads "refused: Bash rm" in red, with the buttons "Code" and "dismiss". -->

### The pane

`/codecell` or a click on the row opens the pane, also while Claude works:

<img alt="The pane has the tabs Now, Calls, Setup and a help button. Now lists the running call and a background job, each with a stop button." src="assets/screen-pane.png" width="840">

<!-- Screenshot of the pane, tab "1 Now": a Python call that runs for 00:08 with 2 calls, its title and a stop button; job1 that runs for 00:15, its title and the buttons "stop" and "copy output path". The last line lists the keys. -->

| Tab   | Content                                                                                               |
| ----- | ----------------------------------------------------------------------------------------------------- |
| Now   | A problem, the running call, background jobs, idle interpreters                                       |
| Calls | The last 20 calls. Open one to see its code and output, copy the code, or go to it in the transcript. |
| Setup | Interpreters, sandbox, steering and limits                                                            |

| Key                  | Action                                                                           |
| -------------------- | -------------------------------------------------------------------------------- |
| `1` `2` `3`, `←` `→` | Change the tab                                                                   |
| `j` `k`, `tab`       | Go to the next or previous item                                                  |
| `enter`              | Open or press the item                                                           |
| `s`                  | Stop the running call                                                            |
| `x`                  | Stop the oldest job. Claude learns it with your next prompt, and no turn starts. |
| `r`                  | Reset the idle interpreters (asks first)                                         |
| `d`                  | Dismiss a problem                                                                |
| `t`, `c`             | In an open call: go to it in the transcript, copy its code                       |
| `?`                  | Show all keys                                                                    |
| `esc`                | Back. In a list: close                                                           |

In fullscreen, everything also works with the mouse. If the pane has no focus, click it or press `ctrl+x tab`. Code and output of past calls stay in memory only, so a reload of the mod drops them from the pane.

## Libraries

Use the standard library first. The [skill](../skills/code-patterns/SKILL.md) holds a tested list of one-line idioms.

| Library          | Language   | Add it when                                                                 |
| ---------------- | ---------- | --------------------------------------------------------------------------- |
| `pyyaml`         | Python     | You read YAML. The standard library has no YAML parser.                     |
| `beautifulsoup4` | Python     | You extract text or links from HTML.                                        |
| `duckdb`         | Python     | You run SQL over many CSV, JSON or SQLite files. It is large (about 49 MB). |
| `csv-parse`      | TypeScript | You read CSV with quoted fields. Bun has no CSV parser.                     |
| `linkedom`       | TypeScript | You parse HTML.                                                             |

These have no need in most scripts: pandas, polars, httpx, rich, yaml (JS), zx. Bun has YAML, TOML, JSONL, glob and fetch built in.

### Make a library available

The mod installs nothing. A script can import what its environment has.

1. In a project, add it to the project: `uv add --dev pyyaml`, or `bun add csv-parse`.
2. Without a project environment, make one for Python and point the `python` option to it:

   ```sh
   uv venv ~/.venvs/codecell
   uv pip install --python ~/.venvs/codecell pyyaml beautifulsoup4
   ```

   Set `python` to the absolute path of `.venvs/codecell/bin/python` in your home folder.

A set `python` option replaces the environment of the project in every session. Libraries for TypeScript must come from the `node_modules` of the project.

## Project helpers

Project code imports with no setup: the project's package, its dependencies and local modules. Loose modules resolve from the session's working folder.

```python
from tools.db import q
```

```ts
import { q } from "./lib/db";
```

Claude does not know your helpers. [Name them in `AGENTS.md`](for-agents.md#name-your-project-helpers).
