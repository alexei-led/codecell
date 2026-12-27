# Guide

## What code can call

| Python                      | TypeScript                             | Does                          |
| --------------------------- | -------------------------------------- | ----------------------------- |
| `bash("git status")`        | `await bash("git status")`             | Claude Code's Bash tool       |
| `tool("Read", file_path=p)` | `await tool("Read", { file_path: p })` | Any other tool, MCP tools too |
| `jobs()`, `stop("job1")`    | `await jobs()`, `await stop("job1")`   | Background jobs               |

- A call returns the text that the model would read. `.data` holds the structured result.
- Python also takes a call as TypeScript writes it, `await tool("Read", {"file_path": p})`, and finds the data without `.data`: `r.stdout`, `r["file"]`. Top-level `await` works for other code too. Each call to `Code` has an event loop of its own, so a task does not go on in the next one.
- A refused or failed call raises `ToolError`.
- Code cannot start another `Code` call.
- The last expression is printed. In Python it is the `repr`, so use `print()` for text.
- Printed output over 30,000 bytes is cut in the middle. The result names the lines that were cut and a file that holds all of it, up to 10 MB. The file goes with the interpreter, so a background job has none.
- `bash()` gives the code the whole output, also when it is long. Claude Code cuts it only for the model.
- Two outputs reach the code cut, and the result says so. Of a command that fails, Claude Code gives about 10,000 characters, without the middle: end the command with `; true` to get all of it. Of a long output that it could not save to disk, it gives the start.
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
- A subagent can start one too. The message goes to that subagent, and wakes it if it had finished. The main conversation gets the message instead if the subagent was stopped, if you stop the job, or after a reload of the mod. With `--no-session-persistence` a finished subagent cannot be woken, and the tool calls of its job fail.

## Subagents

A subagent, in the foreground or the background, gets `Code` like the main conversation, with interpreters of its own. An agent with a `tools` list needs `Code` in it:

```yaml
tools: Read, Bash, Code
```

- The rules, the tools and the permission mode of the subagent hold for its `Code` calls and for `tool()` and `bash()` in them.
- Its interpreters end with its turn. If a message resumes it, its next call says that the variables are gone.
- The pane and the row by the prompt show running calls of the main conversation only. Background jobs of subagents are there too.
- Bash steering does not refuse or hint in a subagent.
- A teammate in an agent team does not get `Code`: Claude Code lets no mod run tools under a teammate. It uses Bash.

Code can also start subagents, several at once, and use their answers. Give `run_in_background: false`, or the call returns before the subagent has an answer:

```python
from concurrent.futures import ThreadPoolExecutor


def ask(f):
    return tool(
        "Agent",
        description=f"Review {f}",
        subagent_type="Explore",
        run_in_background=False,
        prompt=f"List the bugs in {f}",
    )


with ThreadPoolExecutor() as p:
    reports = dict(zip(files, p.map(ask, files)))
```

The wait does not count toward the time limit of the call. Each subagent costs tokens as usual.

## What you see

Each call is a card. The title says what the code does, in the words of Claude.

| State   | The card shows                                                                                                              |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| Running | the first 8 lines of code, and after 3 seconds the time and the latest tool call                                            |
| Done    | the output and one dim line: `0.8 s · 2 calls · edited a.ts · 38k chars stayed in the code`                                 |
| Failed  | a red frame and the end of the output. For Python also the code around the failing line; a TypeScript error quotes the line |

How to open a card:

| Layout                             | Click `▸`                                    | `Ctrl+O`                                                 |
| ---------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| Fullscreen (`"tui": "fullscreen"`) | opens and folds that card                    | opens all cards, if `verbose` is off                     |
| Other                              | not possible: the terminal reports no clicks | opens all cards. With `verbose` on, they are always open |

A card draws the diff of what the code changed with `tool("Edit")` and `tool("Write")`, up to 24 lines; open the card for more. For a new file it gives only the name. "Edited" names the files. The diffs of the last 20 calls stay, until a reload. A card does not show what plain code wrote, as with `open()`: use `git diff` for that. A yellow line tells you when commands of the code asked to run outside the sandbox.

"Stayed in the code" counts what tool calls returned to the code. It is the most that the tool can have saved, not a measured saving.

<img alt="A running card shows 8 lines of code and: running 00:06, 2 calls, Bash wc. The row by the prompt shows the call, one background job and a Code button." src="assets/screen-running.png" width="840">

<!-- Screenshot: a card with a title and a Python call that runs bash('wc -l ...') and time.sleep(4) for each file in logs/. Under the code: "running 00:06, 2 calls, Bash wc". The row by the prompt reads "py 00:06, 2 calls, 1 job 00:13" with the button "Code". -->

### The row by the prompt

The row appears for a long call, a background job or a problem, and only then. A problem is a call that was refused, crashed or reached its time limit. It stays until your next prompt, or until you press `dismiss`. A click on the row opens the pane.

<img alt="The code tried bash('rm build/old.log'). The card and the row by the prompt say refused: Bash rm. The row has the buttons Code and dismiss." src="assets/screen-refused.png" width="840">

<!-- Screenshot: Python code calls bash('rm build/old.log') in a try block. The output is "Bash: Permission to use Bash with command rm build/old.log has been denied." The dim line reads "0.0 s, refused: Bash rm". The row by the prompt reads "refused: Bash rm" in red, with the buttons "Code" and "dismiss". -->

### The pane

`/codecell` (or `/code-cell`) and a click on the row open the pane, also while Claude works. Its first line has the version of the mod, what runs and whether the sandbox is on.

<img alt="The Home tab: a Python card that runs and a TypeScript card, a running call with a stop button and a bar of its time limit, a background job, recent calls and the versions." src="assets/screen-pane.png" width="840">

<!-- Screenshot of the pane, tab "1 Home": cards for Python (running, 3.15.2, .venv/bin/python) and TypeScript (idle, Bun 1.5.0); a running Python call with its stop button and a bar of its time limit; job1 with stop and copy path; recent calls; the versions of Python, Bun, uv and Claude Code. -->

| Tab      | Content                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Home     | A problem, both interpreters, the running call, background jobs, the last calls, versions                                                        |
| Calls    | The last 20 calls. Open one to see its code and output, copy the code, or go to it in the transcript.                                            |
| Runtimes | The versions of Python, Bun, uv and Claude Code, where Python comes from, the sandbox, and which tools the code called                           |
| Settings | The [options](install.md#configure). Change them with `‹` `›`, `-` `+` or a click, then save. A save loads the mod again, so variables are lost. |

The bar of a running call measures its time limit. Like the limit, it counts the time the code runs, not the time it waits for tools.

<img alt="The Runtimes tab: Python and Bun with their versions, uv, Claude Code and the sandbox, and a bar chart of the tools that code called." src="assets/screen-runtimes.png" width="840">

<!-- Screenshot of the tab "3 Runtimes": Python 3.15.2 from .venv/bin/python, Bun 1.5.0 for TypeScript and JavaScript, uv 0.14.0, Claude Code 2.1.358, sandbox on, and "Read 5" under "Called from code". -->

Versions show when the pane opens. To read them, the mod runs `uv`, `bun` and `python3` with `--version`. It runs nothing of your project for this: not a program inside it or in the active virtual environment, and not a `python` or `bun` command that you set yourself. For Python it reads `pyvenv.cfg` or `.python-version`. A `○` marks a version that is not confirmed: the pane shows the exact interpreter once one holds your variables.

<img alt="The Settings tab: three time limits with arrows and bars, and the choices use and steer." src="assets/screen-settings.png" width="840">

<!-- Screenshot of the tab "4 Settings": timeout 120 s, maxTimeout 600 s and backgroundTimeout 3600 s, each with arrows and marked default; use with low, balanced (chosen), high and max; steer with auto (chosen), deny, hint and off. The Python and Bun commands are below, out of sight. -->

| Key                      | Action                                                                           |
| ------------------------ | -------------------------------------------------------------------------------- |
| `1` `2` `3` `4`, `←` `→` | Change the tab                                                                   |
| `j` `k`, `tab`           | Go to the next or previous item                                                  |
| `enter`                  | Open or press the item                                                           |
| `s`                      | Stop the running call. In Settings: save                                         |
| `x`                      | Stop the oldest job. Claude learns it with your next prompt, and no turn starts. |
| `r`                      | Reset the idle interpreters (asks first)                                         |
| `d`                      | Dismiss a problem                                                                |
| `-` `+`, `z`             | In Settings: change the value of a row, revert                                   |
| `v`                      | In Runtimes: check the versions again                                            |
| `t`, `c`                 | In an open call: go to it in the transcript, copy its code                       |
| `?`                      | Show all keys                                                                    |
| `esc`                    | Back. In a list: close                                                           |

In fullscreen, everything also works with the mouse. If the pane has no focus, click it or press `ctrl+x tab`. Code and output of past calls stay in memory only, so a reload of the mod drops them from the pane.

### The command

| Type                             | Does                                               |
| -------------------------------- | -------------------------------------------------- |
| `/codecell`                      | Opens the pane                                     |
| `/codecell status`               | Says what runs                                     |
| `/codecell runtimes`             | Lists the versions                                 |
| `/codecell doctor`               | The same, with what to do about a missing one      |
| `/codecell calls [n]`            | Lists the last calls                               |
| `/codecell get [option]`         | Shows options                                      |
| `/codecell set <option> <value>` | Changes an option, the same one that `/config` has |
| `/codecell unset <option>`       | Puts the default back                              |
| `/codecell stop [cell\|job1]`    | Stops the running call or a job                    |
| `/codecell reset`                | Resets the idle interpreters (asks first)          |
| `/codecell help`                 | Lists these                                        |

Once you type a letter of a word, the prompt suggests the rest under Claude Code's own suggestions. Pick a row with `↓` and take it with `tab`.

A change asks first when it would lose variables or end a run. A change of `python` or `bun` always asks, because it names a program that runs. It works only at the prompt of the session and in the pane in your terminal, not from Remote Control or the SDK. Under `claude -p` nobody can answer, so such a change is not saved.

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
