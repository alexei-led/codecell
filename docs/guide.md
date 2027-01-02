# Guide

## What code can call

| Python                      | TypeScript                             | Does                          |
| --------------------------- | -------------------------------------- | ----------------------------- |
| `bash("git status")`        | `await bash("git status")`             | Claude Code's Bash tool       |
| `tool("Read", file_path=p)` | `await tool("Read", { file_path: p })` | Any other tool, MCP tools too |
| `jobs()`, `stop("job1")`    | `await jobs()`, `await stop("job1")`   | Background jobs               |

- A call returns the text that the model would read. `.data` holds the structured result.
- Python also takes a call as TypeScript writes it, `await tool("Read", {"file_path": p})`, and finds the data without `.data`: `r.stdout`, `r["file"]`. Top-level `await` works for other code too. Each call to `Code` has an event loop of its own, so a task does not go on in the next one.
- A refused or failed call raises `ToolError`. [`bash(command, check=False)`](#failed-commands) returns a failed command instead.
- `edit(path, old, new)`, or `edit(path, [(old, new), ...])` for several changes, goes through Claude Code's Edit. In TypeScript: `await edit(path, [[old, new]])`. It makes all the changes or none: each old text must be in the file exactly once, else the error shows the closest lines. `replace_all=True` (TypeScript: `{ replaceAll: true }`) changes each place.
- `bash(command).json()` is the JSON value in the output, also with lines of stderr around it.
- Python has `json`, `re`, `os`, `glob` and `Path`, and loads `sys`, `time`, `datetime`, `math`, `shutil`, `tempfile`, `itertools`, `statistics`, `collections`, `Counter`, `defaultdict` and `ThreadPoolExecutor` when the code names them.
- Code cannot start another `Code` call.
- The last expression is printed. In Python it is the `repr`, so use `print()` for text. The result of a call prints as its text.
- Printed output over 20,000 bytes is cut in the middle. The result names the lines that were cut and a file that holds all of it, up to 10 MB. The file goes with the interpreter. That of a background job stays for 3 days.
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

One `bash()` call took about 270 ms on one test machine, because the permission rules and the hooks run. In auto mode, a call with run-time data took 1 to 3 seconds, because it is [reviewed by itself](permissions.md#auto-mode). A direct `subprocess` took 8 ms. But no permission rule, hook or auto mode sees a direct subprocess. Only the sandbox limits it.

So use `bash()`, and run independent commands in parallel. `batch()` does that, 8 at once, and returns a result for each command, in their order:

```python
results = batch(["make lint", "make test"])
[(r.command, r.ok, r.code) for r in results]
```

```ts
const results = await batch(["make lint", "make test"]);
results.map((r) => [r.command, r.ok, r.code]);
```

| Need                                 | Use                                            |
| ------------------------------------ | ---------------------------------------------- |
| Some may fail: checks, reads, probes | `batch(commands)`, then look at `.ok`          |
| No more work after the first failure | `batch(commands, stop_on_error=True)`          |
| Each step needs the one before       | plain `bash()` calls: the first failure raises |

- `batch()` prints a line with every refused command, the first five failed ones and how many more failed, so a failure shows also when the code does not look.
- With `stop_on_error` (TypeScript: `stopOnError`), commands that already run go on. Those that did not start come back as skipped, with `.code` empty. `workers` changes how many run at once.
- Run reads and checks in parallel. Run edits, `git` and deploys one at a time.
- Nothing is all-or-nothing: what ran stays. Check all that can fail first, then change.
- Retry only a command that is safe to run twice, such as a read. Never retry a push, a deploy or a refused call.
- For other tools use `ThreadPoolExecutor`, or `Promise.allSettled`. When a call in a TypeScript cell fails, the cell waits up to 10 minutes for its other calls, so that one failure in `Promise.all` does not cancel the rest. A chain that does something slow between two calls, such as a sleep, can still end there: use `Promise.allSettled` to wait for all of it. A cell without a failure cancels what it did not await.

### Failed commands

`bash(command, check=False)` (TypeScript: `bash(command, { check: false })`) returns a command that exited with a code other than 0, with `.ok` false and `.code`. A refusal still raises `ToolError`. Claude Code takes an exit of 1 from `grep`, `test` or `diff` for no failure: such a result is `.ok`, with `.code` 1. A command that Claude Code moved to the background, as at its time limit, has not ended: `.ok` is false and `.code` empty, and `bash()` does not raise. Check `.ok` before a step that depends on a long command.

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

A subagent, in the foreground or the background, gets `Code` like the main conversation, with interpreters of its own. An agent with a `tools` list needs `mcp__codecell__Code` in it, and each tool that the code calls:

```yaml
tools: Read, Bash, mcp__codecell__Code
```

- The rules, the tools and the permission mode of the subagent hold for its `Code` calls and for `tool()` and `bash()` in them.
- Its interpreters end with its turn. If a message resumes it, its next call says that the variables are gone.
- The pane and the row by the prompt show running calls of the main conversation only. Background jobs of subagents are there too.
- Bash steering does not refuse or hint in a subagent.
- A teammate in an agent team does not get `Code`, and neither does an agent of a workflow: Claude Code lets no mod run tools under them. They use Bash.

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

Each call is a card. Its first line has a state symbol, what the code does in the words of Claude, the language and the time it ran. The row by the prompt, the pane and `/codecell` use the same symbols.

| Symbol | The call                                 |
| ------ | ---------------------------------------- |
| `✓`    | ended well                               |
| `⚠`    | ended well, but a call in it was refused |
| `✗`    | failed, was refused or reached its limit |
| `■`    | was stopped                              |
| `●`    | runs                                     |
| `⏸`    | waits for your answer to its dialog      |

| State   | The card shows                                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Running | the first 3 lines of code. After 3 seconds also the run time against the limit, the tool call under way and how many calls ran                   |
| Done    | up to 3 lines of output, the changed files, and one dim line: `▸ 12 more lines · 28 lines of code · 27 calls: Read 11, Edit 9, +1`               |
| Failed  | a red frame, the error, the line of the code that failed, and `▸ traceback, 9 lines · code, 28 lines`. With no error line: the end of the output |

A failed command that the code took with [`check=False`](#failed-commands) is normal work: the card stays `✓` and says `2 of 27 calls failed`.

An open card has all of the code and output, all diffs and the facts: the time, the calls, and how many characters "stayed in the code". That counts what tool calls returned to the code. It is the most that the tool can have saved, not a measured saving.

| Layout                             | Click `▸`                                    | `Ctrl+O`                                                 |
| ---------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| Fullscreen (`"tui": "fullscreen"`) | opens and folds that card                    | opens all cards, if `verbose` is off                     |
| Other                              | not possible: the terminal reports no clicks | opens all cards. With `verbose` on, they are always open |

A card has one line for each file that the code changed with `tool("Edit")` and `tool("Write")`, such as `M hooks/limits.ts +4 -4`, with `A` for a new file. A folded card draws the diffs too when all of them have at most 12 lines; an open one draws up to 200 lines. The diffs of the last 20 calls stay, until a reload. A card does not show what plain code wrote, as with `open()`: use `git diff` for that. A yellow line, also on a folded card, tells you when commands of the code asked to run outside the sandbox.

### The row by the prompt

The row appears for a long call, a background job, a dialog that code waits for or a problem, and only then.

```text
● py 00:42/120s  Run lint and tests · Bash make test   +1 job 03:10
⏸ py 01:05  waits for you: Bash git push
✗ Update the version: Edit: String to replace not found   [dismiss]
```

A problem is an error, a refused call, a crash or a time limit. An error of the code goes when the next call starts. The others stay until your next prompt, or until you press `dismiss`. A click on the row opens the pane, on the call with the problem.

The row says `waits for you` only when Claude Code reports an open permission dialog for a call from the code. It does not hear of every dialog; then the call shows as running.

### The pane

`/codecell` (or `/code-cell`) and a click on the row open the pane, also while Claude works.

```text
codecell 0.8.0  py 3.15.2 · bun 1.5.0 · sandbox on

RUNNING
● py   Run lint and tests                   00:42/120s  [stop]
       Bash make test · 3 calls
● job1 Watch the deploy           03:10  [stop] [copy path]

CALLS (20 kept)                         ○ py idle  [reset]
✗ 15:06 Update the version               Edit: not found
⚠ 15:05 Remove the old log           refused: Bash rm bui…
✓ 15:04 Rename the limit option             3 files  3.4s
```

Its first line has the version of the mod, the versions of Python and Bun if they fit, and whether the sandbox is on. Then come the running call and the background jobs, then the last 20 calls. Open a call to see its code and output, to copy the code or to go to it in the transcript. The run time of the running call, like its time limit, does not count the time it waits for tools.

| Key            | Action                                                                           |
| -------------- | -------------------------------------------------------------------------------- |
| `j` `k`, `tab` | Go to the next or previous item                                                  |
| `enter`        | Open or press the item. The pane opens on the newest call                        |
| `s`            | Stop the running call                                                            |
| `x`            | Stop the oldest job. Claude learns it with your next prompt, and no turn starts. |
| `r`            | Reset the idle interpreters (asks first)                                         |
| `b`, `t`, `c`  | In an open call: back, go to it in the transcript, copy its code                 |
| `esc`          | Back. In the list: close                                                         |

In fullscreen, everything also works with the mouse. If the pane has no focus, click it or press `ctrl+x tab`. Code and output of past calls stay in memory only, so a reload of the mod drops them from the pane.

Versions are read when the pane opens and for `/codecell runtimes`. To read them, the mod runs `uv`, `bun` and `python3` with `--version`. It runs nothing of your project for this: not a program inside it or in the active virtual environment, and not a `python` or `bun` command that you set yourself. For Python it reads `pyvenv.cfg` or `.python-version`.

### The command

| Type                             | Does                                                                  |
| -------------------------------- | --------------------------------------------------------------------- |
| `/codecell`                      | Opens the pane                                                        |
| `/codecell status`               | Says what runs                                                        |
| `/codecell runtimes`             | Lists the versions. A `○` marks one that is not confirmed             |
| `/codecell doctor`               | The same, with what to do about a missing or broken one               |
| `/codecell calls [n]`            | Lists the last calls                                                  |
| `/codecell stats [days]`         | [Calls, errors and savings](#statistics), 7 days by default           |
| `/codecell get [option]`         | Shows options                                                         |
| `/codecell set <option> <value>` | Changes an [option](install.md#configure), the same one `/config` has |
| `/codecell unset <option>`       | Puts the default back                                                 |
| `/codecell stop [cell\|job1]`    | Stops the running call or a job                                       |
| `/codecell reset`                | Resets the idle interpreters (asks first)                             |
| `/codecell help`                 | Lists these                                                           |

Once you type a letter of a word, the prompt suggests the rest under Claude Code's own suggestions. Pick a row with `↓` and take it with `tab`.

A change of an option loads the mod again, so variables are lost. It asks first when it would lose variables or end a run. A change of `python` or `bun` always asks, because it names a program that runs. It works only at the prompt of the session, not from Remote Control or the SDK. Under `claude -p` nobody can answer, so such a change is not saved.

## Statistics

`/codecell stats` reads the [usage records](development.md#usage-records) of this machine, split by project. It shows `Code` and Bash calls and how many ended well, what tool calls in code returned and did not print, why calls did not end well, and Bash calls that could have been `Code`. The saving is an upper bound: with Bash, the model might have asked for less. Records from before 0.6.0 have no error reason and show as `error`.

It needs `python3` or uv outside the project: a Python of the project does not run.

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
