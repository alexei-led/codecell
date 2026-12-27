---
name: code-patterns
description: Patterns, traps and a standard-library cheat sheet for the Code tool. Use before multi-step data work or a background job in Code, and when a Code call behaved unexpectedly.
---

# Code tool patterns

## Pick the tool

The description of the Code tool comes first: the user can ask for more or less of it. Without a word there:

| Task                                              | Use                            |
| ------------------------------------------------- | ------------------------------ |
| One command: git, a build, a test run             | Bash                           |
| Read a file that you must see whole               | Read                           |
| One change in a source file                       | Edit                           |
| Several changes, and the check after them         | Code, with `tool("Edit", ...)` |
| Loop, parse, count, join, several dependent calls | Code                           |

Change files from code with `tool("Edit")` or `tool("Write")`, not with `open()`: the user sees a diff of those only. Edit needs a `tool("Read")` of the file before it.

## Work pattern

1. Do one whole step in one Code call: load, transform, print the answer.
2. Keep the data in variables. Print counts, the top N and samples, not the data.
3. In the next call, use the variables. Do not load the data again.
4. Cut long values before you print: `print(x[:2000])`, `console.log(x.slice(0, 2000))`.

Run independent tool calls in parallel. Each `bash()` or `tool()` call pays the rules and the hooks.

```python
from concurrent.futures import ThreadPoolExecutor

with ThreadPoolExecutor(8) as pool:
    outs = list(pool.map(lambda f: bash(f"wc -l {f}"), files))
```

```ts
const outs = await Promise.all(files.map((f) => bash(`wc -l ${f}`)));
```

Quote file names that come from data before you put them in a command: `shlex.quote(f)` in Python, `Bun.$.escape(f)` in TypeScript.

A refused or failed call raises `ToolError`. Catch it where one failure must not stop the step. After a refusal, do not get the same result with `open()` or `subprocess`.

```python
try:
    out = bash("make lint")
except ToolError as e:
    out = f"failed: {e}"
```

```ts
let out: string;
try {
  out = await bash("make lint");
} catch (e) {
  out = `failed: ${e}`;
}
```

Background job (`background: true`): put everything the job needs in its code, because it has no variables from your session. It returns at once, and a message brings the output. Do not poll. In a subagent, you can end your turn: the message wakes you, but your variables are gone then.

Subagents from code: `tool("Agent", description=..., prompt=..., subagent_type=..., run_in_background=False)` returns the report. Run several with `ThreadPoolExecutor` or `Promise.all`. Without `run_in_background=False` it returns before there is a report.

## Traps

| Trap                                                                         | Do this                                                                                                                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bash("x")` as the last expression prints a quoted string with `\n` escapes  | `print(bash("x"))`, or `console.log`                                                                                                                    |
| Another plugin can shorten what `bash()` and `tool()` return                 | If a count looks too low, compare `len(out)` with the source                                                                                            |
| `tool("Read", ...)` returns text with line numbers                           | Use `.data["file"]["content"]`, or `open()`                                                                                                             |
| Esc or the time limit: Python usually keeps variables, TypeScript loses them | Keep in variables only what you can compute again, and keep each step short                                                                             |
| Output over 30,000 bytes: the middle is cut                                  | Print less. The message names a file with all of it: search that, do not run the code again                                                             |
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
