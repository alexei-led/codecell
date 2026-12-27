# code-tool

A Claude Code mod that adds a `Code` tool: persistent Python and TypeScript sessions whose code can call Claude Code's other tools. The model writes one script and prints the answer, instead of chaining Bash commands and reading every step.

```
Code({ code: "import json; rows = json.load(open('data.json')); len(rows)" })
Code({ code: "rows[0]" })                          // variables stay
Code({ language: "ts", code: "(await bash('git log --oneline')).split('\\n').length" })
Code({ background: true, code: "..." })            // returns at once, a message brings the output
```

Needs Claude Code 2.1.358 or later (the version it was built and tested on), [uv](https://docs.astral.sh/uv/) for Python and [Bun](https://bun.sh) 1.5 for TypeScript. Tested on macOS only.

## Try it

```
claude --plugin-dir /path/to/code-tool
```

## What the code can do

| In Python | In TypeScript | Does |
| --- | --- | --- |
| `bash("git status")` | `await bash("git status")` | Claude Code's Bash tool |
| `tool("Read", file_path="a.md")` | `await tool("Read", { file_path: "a.md" })` | any other tool |
| `jobs()`, `stop("job1")` | `await jobs()`, `await stop("job1")` | background runs |

- Each call gives the tool's text, with the structured result in `.data`, and raises `ToolError` when it is refused or fails.
- Python runs in the project's uv environment as it is. TypeScript finds the project's `node_modules`. Neither installs anything.
- Esc and the time limit stop the code. Python keeps its variables. TypeScript loses them, because Bun cannot interrupt running code.
- Background runs use a fresh interpreter, survive Esc, and end with the session or a reload of the mod. Subagents cannot start them.

## Permissions

- **Sandbox:** the code follows the folder's `sandbox` setting, as Bash does. On but unavailable, it does not start.
- **The call:** runs unasked only where the sandbox lets Bash run unasked. Otherwise it needs an allow rule, your approval, or auto mode's classifier.
- **Tool calls in the code:** made as the agent's own, so deny rules, dialogs and the classifier hold.
- **Without a sandbox, plain code is not covered by permission rules.** A `Read` deny rule stops `tool("Read")`, not `open()`.

**Auto mode after February 16, 2027.** Claude Code's server gives no verdict on a tool that a mod adds under a plain name. The mod gets one by making the call again through `$.agent.call`, which uses Claude Code's own classifier requests. [Those are announced to end](https://code.claude.com/docs/en/auto-mode-classifier-billing#when-the-fallback-ends) on that date. The page does not mention mods, so expect prompts or denials without a sandbox from then on, and test before.

## Options

Set them in `/config`. A change reloads the mod, and variables are lost.

| Option | Default | |
| --- | --- | --- |
| `timeout` | 120 | seconds for a call that names no limit; waiting on tool calls is not counted |
| `maxTimeout` | 600 | the most the model can ask for |
| `backgroundTimeout` | 3600 | the default and the most for a background run |
| `python` | `uv run --no-sync --no-cache python` | |
| `bun` | `bun --no-install` | |
| `steer` | `deny` | `deny` refuses inline Python and JavaScript in Bash and hints on loops and long pipelines; `hint` only hints; `off` leaves Bash alone |

## Usage records

Every `Code` and `Bash` call adds a line to `~/.claude/plugins/data/code-tool*/usage.jsonl`: outcome, sizes, times, model and the names of tools called from the code. Code, commands and output are never stored, and nothing leaves the machine.

```
uv run scripts/usage.py --days 7 --by model
```

## Development

```
claude plugin validate .
claude plugin test .              # the mod against Claude Code's engine
uv run tests/kernels.py           # both interpreters over their pipes
bunx --package typescript tsc --noEmit -p .   # after Claude Code has loaded the mod once
```
