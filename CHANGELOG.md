# Changelog

## 0.8.0 (2027-01-02)

- `edit(path, [(old, new), ...])` changes a file through Claude Code's Edit. It makes all the changes, or none when an old text is not there exactly once, and then shows the closest lines. So does a failed `tool("Edit")`.
- `bash(command).json()` parses the one JSON value of an output, also with stderr lines around it.
- After an error Python names the variables that the code did not get to set. The traceback has one line for each of your own frames and none of the standard library's.
- Python has more names without an import: `sys`, `time`, `datetime`, `math`, `shutil`, `tempfile`, `itertools`, `statistics`, `collections`, `Counter`, `defaultdict` and `ThreadPoolExecutor`. Each is loaded when the code first uses it.
- **Printed output over 20,000 bytes is cut in the middle.** It was 30,000. The result still names a file with all of it, now for a background job too.
- `maxTimeout` can go up to 1800 seconds. It was 1140.
- Claude is told to run a suite, a build or a wait of over 2 minutes in the background.
- When the conversation is compacted, the summary lists the variables that are still there.
- In auto mode, a text put together with `+` from constants counts as spelled out, as an f-string does: `bash("git -C " + repo + " log")`. So such a call needs no second review.
- When auto mode's reviewer is busy, the call is tried once more. A refusal is never retried.
- The code no longer reads `Shell cwd was reset to ...` after a command with `cd`.
- A result as the last expression prints as its text. Python quoted it, and TypeScript printed an object.
- Code that replaces `sys.stdout` no longer hides the output of the next calls.
- **New cards.** A folded card is about seven lines: a symbol for the state (`✓` `⚠` `✗` `■`), up to three lines of output, the changed files and one line for the rest. A failed card shows the error and the line of code first. A running one shows the tool call under way and the time against the limit.
- **The pane is one view:** what runs and the last 20 calls. The Stats, Settings and Runtimes tabs are gone. `/codecell stats`, `set`, `runtimes` and `doctor` print the same, and `/config` changes options.
- The row by the prompt and the card say when code waits for your answer to a permission dialog.
- An error of the code shows in the row by the prompt until the next call.
- A refused or cut command is named with its arguments, not only its first word.
- Usage records also have the permission mode, the time until an interpreter was ready, and how many inner calls needed their own review. `scripts/usage.py --by mode` splits by it.

## 0.7.0 (2027-01-01)

**Change your settings: the tool is now `mcp__codecell__Code`.** A rule, hook matcher or `tools` list with the old name `Code` has no effect. That includes a deny rule. The mod shows a line at the start of a session when your settings still have the old name in rules or hooks.

- In auto mode, Claude Code's server reviews the script, as it does for MCP tools. Before, `Code` was refused or asked about each time behind some gateways and with `DO_NOT_TRACK` set.
- In auto mode, a `bash()`, `tool("Edit")` or `tool("Write")` that the reviewed code spells out runs without a second review, and so does a local read. A call with run-time data is still reviewed by itself. Deny rules, ask rules and hooks hold for every call. The card counts both kinds. [Auto mode](docs/permissions.md#auto-mode).
- A call on which auto mode came to no verdict is tried once more. Refusals in the code say what to do: about a reviewer model that the gateway does not serve (`CLAUDE_CODE_AUTO_MODE_MODEL`), a missing verdict, or a tool that the subagent lacks.
- When Claude Code does not take the tool, the mod says so, and Bash keeps its inline code.
- After `/clear` or `/resume` the tool's text names the Python and Bun that are there now.
- A call of another mod no longer stops code that runs. It is refused until that code ends.
- Inline code in Bash is steered to the tool under `claude -p` in auto mode too.

## 0.6.2 (2026-12-30)

- With `verbose` on in fullscreen, the last cards of a resumed conversation are folded like the others. They opened with all their code.

## 0.6.1 (2026-12-29)

The first published 0.6 release. 0.6.0 was tagged but never published, so this one brings all of 0.6.0 below too.

- A TypeScript cell in which a call failed waits until its other calls have read a long output and a `batch()` has printed its failures. After an error of the code itself it no longer waits.
- The Stats tab and `/codecell stats` never let uv try a Python of the project or of the active virtual environment.
- The model is told of a refused call that its code did not show.
- `batch()` runs every command whatever `workers` is. In TypeScript, `NaN` ran none.
- An error object with a name that is no string no longer loses the cell's output.
- The statistics count the full size of a long Bash output, the output of failed commands, and each hint once.

## 0.6.0 (2026-12-29)

- `batch(commands)` runs commands in parallel and returns a result for each, failed ones too. It can start no more after a failure. `bash(command, check=False)` returns a command that exited with another code than 0, where it raised `ToolError`.
- When a call in a TypeScript cell fails, the cell waits for its other calls. Before, one failure in `Promise.all` cancelled the commands beside it.
- Python has `json`, `re`, `os`, `glob` and `Path` imported.
- A Stats tab in the pane and `/codecell stats` show calls, errors and savings over 24 hours, 7 days or all records. Runtimes and Settings are now tabs 4 and 5.
- Usage records also have the version, the project's folder name, the class of an error, failed and parallel inner calls, and returned characters by tool.
- A Bash output over 10,000 characters gets a hint to print only the needed part from `Code`, unless `steer` is `off`.
- Agents of a workflow no longer see `Code`. Claude Code lets no mod run tools under them, so each call was refused. They use Bash.

## 0.5.6 (2026-12-29)

- In auto mode, `DO_NOT_TRACK` stops Claude Code from checking `Code` calls, and without a gateway so do `DISABLE_TELEMETRY` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. Claude Code then asked about each call without saying why. The mod now shows the cause and the fix. [Troubleshooting](docs/install.md#auto-mode-cannot-judge-a-call-in-the-code).

## 0.5.5 (2026-12-27)

- When a command in `bash()` fails, Claude Code gives the code only about 10,000 characters of its output, without the middle. The result now says so. Before, a search for failed tests could find two of five and look complete. It also says so when Claude Code could not save a long output to disk and the code got only its start.
- `.data["stdout"]` of a long output holds all of it, as the text of the call does. It was cut.
- Output over 30,000 bytes is still cut in the middle, but the result now names the lines that were cut and a file that holds all of it, up to 10 MB.
- Python takes a tool call as it is written in TypeScript: `await tool("Read", {"file_path": p})`, `await bash("make", {"timeout": 600000})`. A result has `.text`, and its data also without `.data`: `r.stdout`, `r["file"]`. Top-level `await` works for other code too.
- The text of the tool is shorter: at the default `use` level the mod adds about 1,200 tokens to a request, down from about 1,660.

## 0.5.4 (2026-12-27)

- New option `use`: how much Claude is told to use `Code`, with the levels `low`, `balanced`, `high` and `max`. The default is `balanced`: `Code` for loops, parsing, counts, joins, many similar calls, several edits with their check, and long output; Bash for plain commands, Read for files, Edit for a single change. For the text of 0.5.3, set `use` to `high`.
- `steer` has a new default, `auto`, which follows `use`. By default Bash no longer refuses inline Python and JavaScript; it hints when a command starts with it. `deny` works as before for inline code. `off` no longer removes the text about `Code` from the system prompt: set `use` to `low` for that.
- Bash loops and long pipelines get no hint any more.
- The tool's text asks for each shell command to go through `bash()`, not only git and gh, and for file changes with Edit or Write, also from code.
- A card draws the diff of what its code changed with Edit and Write, names the files, and says when commands asked to run outside the sandbox.

## 0.5.3 (2026-12-27)

- Subagents can start background jobs. The output goes to the subagent that started the job, and wakes it if it had finished.
- A subagent that a message resumes learns that its variables are gone.
- Teammates in an agent team no longer see `Code`. Claude Code lets no mod run tools under a teammate, so each call was refused. They use Bash.
- Usage records mark the background jobs of subagents.
- The docs say where Code Mode does not run and codecell does: through gateways and proxies, and with non-Anthropic models. Tested with Qwen 3.5 through a local gateway. The guide has a section on subagents.

## 0.5.2 (2026-12-27)

- The `/codecell` pane has four tabs. Home shows both interpreters, what runs with its time limit, the last calls and the versions. Runtimes shows the versions of Python, Bun, uv and Claude Code, and the tools that code called. Settings changes the options in place.
- The first line of the pane has the version of the mod.
- `/codecell` takes words: `status`, `runtimes`, `doctor`, `calls`, `get`, `set`, `unset`, `stop`, `reset`, `help`, with suggestions as you type. `/code-cell` works too.

## 0.5.1 (2026-12-27)

- The model names the language in each `Code` call: `language` is required, and the tool's text no longer presents Python as the default. A call without it still runs as Python.
- The tool's text says whether Python and Bun are here, so that the model can choose. The mod looks them up with `command -v`, once for a conversation, which runs neither.
- The tool's text and the `code-patterns` skill compare Python and TypeScript side by side and prefer neither.
- The tool's text asks for lean code: no comments, short names, built-ins, bare output. Code that the model writes into project files still follows the project's style.

## 0.5.0 (2026-12-27)

First public release. It needs Claude Code 2.1.358 or later, uv or `python3`, and Bun for TypeScript.

- `Code` tool: Python and TypeScript or JavaScript in interpreters that keep their variables between calls.
- `bash()` and `tool()` call Claude Code's other tools from the code. Permission rules apply to each call.
- Each call is a card with a title. Its code folds when it is done, and a click opens it.
- Background jobs and time limits. A row by the prompt shows what runs, and a pane shows past calls and stops what runs.
- Each interpreter has its own temporary folder. The folder and leftover programs go when the interpreter ends.
- `Code` runs in the sandbox when the `sandbox` setting is on, and asks for permission there too.
- Without the sandbox, permission rules do not see what plain code does: a `Read` deny rule does not stop `open()`. Read [Permissions](https://github.com/alexei-led/codecell/blob/main/docs/permissions.md) before you allow `Code`.
