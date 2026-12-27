# codecell

[![Tests of the released version](https://img.shields.io/github/check-runs/alexei-led/codecell/stable?label=tests)](https://github.com/alexei-led/codecell/actions/workflows/release.yml)
[![Release](https://img.shields.io/github/v/release/alexei-led/codecell)](https://github.com/alexei-led/codecell/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Claude Code 2.1.358 or later](https://img.shields.io/badge/Claude_Code-%E2%89%A5_2.1.358-d97757)](docs/install.md)

A Claude Code mod that adds a `Code` tool: persistent Python and TypeScript that can call Claude Code's own tools, so data stays in variables instead of in the model's context.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <img alt="Bash calls put every result into the model context. One Code call keeps the results in an interpreter and returns one line." src="docs/assets/hero-light.svg" width="840">
</picture>

<!-- Picture: the same task two ways. Left, "Bash calls": four Bash calls (cat of four log files), and every result goes into the model context. Right, "One Code call": the model context holds the code and one line of output. The interpreter runs a for loop with bash("cat "+f) and holds the four results. -->

- **Problem:** a multi-step data task with Bash is many calls, and the model reads every intermediate result.
- **Solution:** the model writes one script. The script loads, filters and counts, and prints only the answer.
- **Tools from code:** `bash()` and `tool()` run Claude Code tools. Permission rules apply to each call.
- **State:** variables, imports and functions stay between calls, one interpreter for each language.

<img alt="Terminal: a card with the title Count 503 lines per log service. Six lines of Python read four log files with tool('Read') and print four counts. 13k chars stayed in the code." src="docs/assets/screen-call.png" width="840">

<!-- Screenshot: a Claude Code session. The user asks for the number of lines with 503 in each file of logs/. Claude makes one Code call, drawn as a card with a title. Its Python loops over the files, calls tool('Read') for each and counts. The output is one line for each service (api 8, auth 6, billing 4, search 3). Under it: "0.6 s, 4 calls, 13k chars stayed in the code". -->

## When to use it

| Use `Code` when                                            | Use Code Mode or Bash when                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| You want Python (your uv environment) or TypeScript on Bun | JavaScript is enough and [Code Mode](https://code.claude.com/docs/en/code-mode) starts for you: it is built in |
| Data must stay in variables across calls                   | The task is one plain command: use Bash                                                                        |
| You want the sandbox around the script itself              | You want one review for each script, not for each tool call                                                    |

In our small test, `Code` showed no saving in total tokens, cost, time or accuracy. It put about half as much tool output into the conversation. See [the measurement](docs/code-mode.md#our-measurement).

## Compared with Code Mode

|                  | Code Mode (experimental, built in) | codecell (this mod)                                                                              |
| ---------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| Setup            | An environment variable            | A plugin, plus Python and Bun                                                                    |
| Languages        | JavaScript                         | Python, TypeScript, JavaScript                                                                   |
| Project packages | Not documented                     | uv environment and `node_modules`                                                                |
| Sandbox          | Shell commands only                | The interpreter too, when `sandbox` is on                                                        |
| Auto mode        | Reviews each script                | Checks each tool call too. [Has a date risk](docs/permissions.md#auto-mode-and-february-16-2027) |
| Background work  | Up to 2 hours, auto or bypass mode | 1 hour by default, any mode                                                                      |
| Subagents        | Yes                                | Foreground only                                                                                  |
| Support          | Anthropic                          | Third party. Tests run on macOS and Linux                                                        |

Code Mode cells come from its documentation. We did not run it. [Full comparison](docs/code-mode.md).

## Quick start

You need Claude Code 2.1.358 or later, [uv](https://docs.astral.sh/uv/) (or `python3`) and, for TypeScript, [Bun](https://bun.sh).

```sh
claude plugin marketplace add alexei-led/codecell
claude plugin install codecell@alexei-led-codecell
```

Start a new session and type `/codecell`: a pane opens.

> [!WARNING]
> Without a [sandbox](docs/permissions.md), permission rules do not see what plain code does: a `Read` deny rule does not stop `open()`.

## Documentation

| Page                                      | Content                                                                                                   |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Install](docs/install.md)                | Requirements, load, configure, tune, troubleshoot                                                         |
| [Guide](docs/guide.md)                    | What code can do, parallel calls, background jobs, UI, libraries                                          |
| [How it works](docs/how-it-works.md)      | Architecture and lifetime of variables                                                                    |
| [Permissions](docs/permissions.md)        | Sandbox, rules, auto mode                                                                                 |
| [Code Mode comparison](docs/code-mode.md) | Table, our measurement, published evidence                                                                |
| [For agents](docs/for-agents.md)          | Blocks for `AGENTS.md` and the system prompt. The mod also ships a [skill](skills/code-patterns/SKILL.md) |
| [Development](docs/development.md)        | Layout, `make` targets, usage records, images                                                             |
