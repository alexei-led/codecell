---
name: code-patterns
description: Patterns, traps and a standard-library cheat sheet for the Code tool. Use before multi-step data work or a background job in Code, and when a Code call behaved unexpectedly.
---

# Code tool patterns

## Pick the tool

The description of the Code tool comes first: the user can ask for more or less of it. Without a word there:

| Task                                              | Use                          |
| ------------------------------------------------- | ---------------------------- |
| One command: git, a build, a test run             | Bash                         |
| Read a file that you must see whole               | Read                         |
| One change in a source file                       | Edit                         |
| Several changes, and the check after them         | Code, with `edit(path, ...)` |
| Loop, parse, count, join, several dependent calls | Code                         |

Change files from code with `edit()` or `tool("Write")`, not with `open()`: the user sees a diff of those only.

```python
edit("src/app.py", [("limit = 30", "limit = 20"), ("def old(", "def new(")])
```

```ts
await edit("src/app.ts", [
  ["limit = 30", "limit = 20"],
  ["old(", "fresh("],
]);
```

`edit()` makes the changes in order, and none of them when an old text is not there exactly once. The error names that change, and the closest lines or the line numbers. To change every place, add `replace_all=True` (ts: `{ replaceAll: true }` as the last argument). It reads the file itself, so you need no `tool("Read")` before it.

## Work pattern

1. Do one whole step in one Code call: load, transform, print the answer.
2. Keep the data in variables. Print counts, the top N and samples, not the data.
3. In the next call, use the variables. Do not load the data again.
4. Cut long values before you print: `print(x[:2000])`, `console.log(x.slice(0, 2000))`.

## Parallel calls and failures

Each `bash()` or `tool()` call pays the rules and the hooks, so run independent ones together. `batch()` runs commands, 8 at once, and returns a result for each, failed ones too. Each result is the output, with `.ok`, `.code` and `.command`.

```python
for r in batch(["make lint", "make test"]):
    print(r.command, r.code, r[-2000:])
```

```ts
for (const r of await batch(["make lint", "make test"]))
  console.log(r.command, r.code, r.slice(-2000));
```

| Need                                        | Python                                 | TypeScript                               |
| ------------------------------------------- | -------------------------------------- | ---------------------------------------- |
| Partial success: each result, failed or not | `batch(cmds)`                          | `await batch(cmds)`                      |
| No new command after a failure              | `batch(cmds, stop_on_error=True)`      | `await batch(cmds, {stopOnError: true})` |
| One command that may fail                   | `bash(cmd, check=False)`               | `await bash(cmd, {check: false})`        |
| Steps that depend on each other             | `bash()` in turn: the first one raises | the same with `await`                    |

- In parallel: reads and checks. One at a time: edits, `git`, deploys, and anything that writes the same files.
- What ran stays ran. For all or nothing, check everything that can fail first, then change.
- Retry only what is safe twice, such as a read over the network. Never retry a write, a push or a refusal.
- `.ok` is false and `.code` empty for a command that Claude Code moved to the background: it has not ended, and `bash()` does not raise. Check `.ok` before a step that depends on a long command.
- `check=False` covers an exit code only. A refusal raises `ToolError`; `batch()` reports it as `.ok` false with `.code` empty. After a refusal, do not get the same result with `open()` or `subprocess`.

Other tools in parallel:

```python
from concurrent.futures import ThreadPoolExecutor

with ThreadPoolExecutor(8) as pool:
    texts = list(pool.map(lambda p: tool("Read", file_path=p), paths))
```

```ts
const settled = await Promise.allSettled(
  paths.map((file_path) => tool("Read", { file_path })),
);
for (const r of settled)
  console.log(
    r.status === "fulfilled" ? r.value.slice(0, 2000) : String(r.reason),
  );
```

Python has these without an import: `json`, `re`, `os`, `sys`, `glob`, `Path`, `time`, `datetime` (the module), `math`, `shutil`, `tempfile`, `itertools`, `statistics`, `collections`, `Counter`, `defaultdict`, `ThreadPoolExecutor`.

Background job (`background: true`): put everything the job needs in its code, because it has no variables from your session. It returns at once, and a message brings the output. Do not poll. In a subagent, you can end your turn: the message wakes you, but your variables are gone then.

Subagents from code: `tool("Agent", description=..., prompt=..., subagent_type=..., run_in_background=False)` returns the report. Run several with `ThreadPoolExecutor` or `Promise.allSettled`. Without `run_in_background=False` it returns before there is a report.

## Traps

| Trap                                                                         | Do this                                                                                                                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json.loads(bash(cmd))` fails on a warning: stderr is in the text            | `bash(cmd).json()`. For JSON lines, parse `.data["stdout"]` line by line                                                                                |
| A key or a type of the data is not what you thought                          | Print the type and keys of one record first: `print(type(d), list(d)[:20])`                                                                             |
| Another plugin can shorten what `bash()` and `tool()` return                 | If a count looks too low, compare `len(out)` with the source                                                                                            |
| `tool("Read", ...)` returns text with line numbers                           | Use `.data["file"]["content"]`, or `open()`                                                                                                             |
| Esc or the time limit: Python usually keeps variables, TypeScript loses them | Keep in variables only what you can compute again, and keep each step short                                                                             |
| Output over 20,000 bytes: the middle is cut                                  | Print less. If the message names a file with all of it, search that and do not run the code again                                                       |
| A failed command gives the code 10,000 characters, without the middle        | To search its output, end the command with `; true`: `bash("make test 2>&1; true")`                                                                     |
| `ModuleNotFoundError` / `Cannot find package`                                | The mod installs nothing. Use the standard library, or ask the user. Do not install a package for one script                                            |
| A temporary file in the project                                              | Write it to `tempfile.gettempdir()` or `os.tmpdir()`: deleted with the interpreter. Another interpreter has another folder                              |
| `BrokenProcessPool`, or `multiprocessing` never ends                         | Another process cannot find a function of a cell. Write the function to a module in `tempfile.gettempdir()`, add the folder to `sys.path` and import it |
| Code failed in the middle                                                    | What ran before the error stays. Fix it and run only the rest                                                                                           |
| Imports of loose modules resolve from the session's working folder           | Run from the project root, or use the installed package                                                                                                 |
| `csv` needs `newline=""`; `tomllib` needs a binary file                      | See the table below                                                                                                                                     |

## Standard library first

| Need               | Python                                                   | TypeScript (Bun)                                                        |
| ------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------- |
| Git-tracked files  | `bash("git ls-files").splitlines()`                      | `(await bash("git ls-files")).trim().split("\n")`                       |
| Glob               | `pathlib.Path(".").glob("**/*.ts")`                      | `await Array.fromAsync(new Bun.Glob("**/*.ts").scan("."))`              |
| JSONL              | `[json.loads(l) for l in open(p, encoding="utf-8")]`     | `(await Bun.file(p).text()).trim().split("\n").map(l => JSON.parse(l))` |
| CSV, quoted fields | `csv.DictReader(open(p, newline="", encoding="utf-8"))`  | None built in. `split(",")` is wrong                                    |
| TOML               | `tomllib.load(open(p, "rb"))` (3.11+)                    | `Bun.TOML.parse(s)`                                                     |
| YAML               | None built in                                            | `Bun.YAML.parse(s)`                                                     |
| Group rows         | `collections.defaultdict(list)`                          | `Object.groupBy(rows, r => r.route)`                                    |
| Count by key       | `collections.Counter(keys).most_common(5)`               | `Object.groupBy(keys, k => k)`, then sort by length                     |
| p95, linear        | `statistics.quantiles(xs, n=20, method="inclusive")[18]` | None built in                                                           |
| HTTP with timeout  | `urllib.request.urlopen(url, timeout=5)`                 | `await fetch(url, { signal: AbortSignal.timeout(5000) })`               |
| SQLite, read-only  | `sqlite3.connect(f"file:{p}?mode=ro", uri=True)`         | `new (await import("bun:sqlite")).Database(p, { readonly: true })`      |

For the project's own helpers, import them: `from tools.db import q`, `import { q } from "./lib/db"`.
