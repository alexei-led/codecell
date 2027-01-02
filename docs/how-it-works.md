# How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <img alt="The model calls Code. Claude Code checks it, the mod runs it in an interpreter process, and serves each tool call from the code through the same check." src="assets/architecture-light.svg" width="720">
</picture>

<!-- Picture: (1) the model calls Code. Claude Code's permission check (rules, hooks, auto mode or dialog) runs, as for any tool; the mod's tool.run hook sends the code to the interpreter. (2) exec, (3) tool call, (4) tool result, (5) done and output go as JSON lines between the mod and the interpreter process (uv Python, or TypeScript and JavaScript on Bun; variables stay; sandboxed when the sandbox setting is on). Each tool() or bash() call goes to a Claude Code tool (Bash, Read, Edit, MCP) through the same rules and hooks; auto mode does not review again what the allowed code spells out. (6) the model gets the printed text. The Mermaid source is docs/assets/src/architecture.mmd. -->

| Part                   | File                                                      | Job                                                                 |
| ---------------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| Mod                    | `hooks/register.tsx`, `code.ts`                           | Registers the tool, runs a call, starts the interpreter             |
| Bridge                 | `hooks/bridge.ts`                                         | Runs a tool call from the code with `$.agent.call`                  |
| Review                 | `hooks/review.ts`, `literals.ts`                          | Tells auto mode which calls the allowed code spells out             |
| Pane                   | `hooks/pane.tsx`, `screens.tsx`                           | What runs, the last calls and the keys                              |
| Versions               | `hooks/versions.ts`, `kernel/probe.sh`                    | The versions in the pane, read without running the project          |
| Statistics             | `hooks/command.ts`, `kernel/stats.sh`, `scripts/usage.py` | The report over the usage records, run without the project's Python |
| Command                | `hooks/command.ts`                                        | `/codecell`, its words and their typeahead                          |
| Python interpreter     | `kernel/python.py`                                        | Runs the code, captures output, watches the time limit              |
| TypeScript interpreter | `kernel/bun.ts`, `bun-worker.ts`                          | Same, on Bun, in a Worker                                           |

The mod registers the tool with `$.tool.register`, so its full name is `mcp__codecell__Code`. Rules, hook matchers and `tools` lists need that name. These pages say `Code` for short. The main conversation and each subagent have their own interpreter for each language.

## Lifetime of variables

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/lifetime-dark.svg">
  <img alt="Variables stay between calls. Esc keeps them in Python and loses them in TypeScript. A background job has its own interpreter and survives Esc." src="assets/lifetime-light.svg" width="720">
</picture>

<!-- Picture: three timelines. Python: x = load(), then len(x), then Esc or the time limit, then x[0]; x is still there. TypeScript: the same calls, but after Esc or the time limit x is lost, because a new worker starts. Background job (background: true): returns at once as job1, has its own fresh interpreter without x, Esc does not stop it, its time limit does, and a message brings its output. Also lost: reset, option change, mod reload, session end. Python code that ignores the interrupt for 5 s: the interpreter restarts. Subagents can start a job too. The Mermaid source is docs/assets/src/lifetime.mmd. -->

| Event                                                                                                                         | Python | TypeScript                                      |
| ----------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------- |
| Next call                                                                                                                     | kept   | kept                                            |
| Esc or time limit                                                                                                             | kept   | lost, because Bun cannot interrupt running code |
| Code ignores the interrupt for 5 s                                                                                            | lost   | lost                                            |
| `sys.exit()` or `process.exit()` in the code                                                                                  | kept   | lost                                            |
| `reset: true`, changed option or sandbox setting, `/cd` or a move to a worktree, mod reload, `/clear`, `/resume`, session end | lost   | lost                                            |
| A subagent's turn ends                                                                                                        | lost   | lost                                            |

After Esc, a time limit or a reset from the pane, the next result tells Claude that variables are lost. Variables outlive a compaction of the conversation, and the mod asks for a list of them in the summary. If an interpreter dies, the result has the end of what the code had printed.

## Cleanup

| What                                                                        | Where it goes                                                    | When it is deleted                                                                   |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Temporary files of the code (`tempfile`, `os.tmpdir()`) and captured output | `codecell.<random>` in the temp folder, one for each interpreter | When the interpreter ends. If something killed it first: at a start three days later |
| Programs that the code left running                                         | the process group of the interpreter                             | Stopped when the interpreter ends, except a program that started its own session     |
| Python bytecode of your modules                                             | not written, so no `__pycache__` in the project                  |                                                                                      |
| All of a background job's output, when its message has a part of it         | a `codecell.<random>` folder of its own                          | At a start three days later                                                          |
| Usage records                                                               | `usage.jsonl` in the plugin's data folder                        | At 10 MB the older half goes                                                         |

An interpreter ends with the session, `/clear` or `/resume`, a reset, a changed option or a reload of the mod. `kernel/start.sh` does the cleanup. A file that the code writes to the project stays.

## Choice of Python

`kernel/python.sh` looks in this order and never creates an environment or downloads Python:

1. `uv python find --no-cache --no-python-downloads`
2. `$VIRTUAL_ENV`, else `.venv`
3. `.venv`
4. `python3`

If the folder of the chosen Python has a `pyvenv.cfg`, the launcher activates that environment for child processes. The `python` option replaces all of this.

The pane shows versions before any call, with no permission prompt, so `kernel/probe.sh` runs nothing of the project. It reads `pyvenv.cfg` of the virtual environment, else `.python-version`, else asks the `python3` on `PATH`. An interpreter that starts reports its own version and path, which the pane shows while it holds variables.
