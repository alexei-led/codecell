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

## Works through gateways and with other models

Claude Code has its own [Code Mode](https://code.claude.com/docs/en/code-mode), and two common setups rule it out. codecell runs in both:

| Your setup                                   | Code Mode                                                                  | codecell                             |
| -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------ |
| Claude Code through a **gateway or proxy**   | **No.** Claude Code says "it isn't offered yet through a gateway or proxy" | **Yes**                              |
| A **non-Anthropic model** behind the gateway | **No.** Only Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 or later           | **Yes**, if the model can call tools |

Tested with Qwen 3.5 9B through a local Ollama gateway, subagents included. Anthropic does not support non-Claude models in Claude Code, and auto mode did not work in that test. [Details](docs/code-mode.md#gateways-and-other-models).

## Quick start

You need Claude Code 2.1.358 or later, [uv](https://docs.astral.sh/uv/) (or `python3`) and, for TypeScript, [Bun](https://bun.sh).

```sh
claude plugin marketplace add alexei-led/codecell
claude plugin install codecell@alexei-led-codecell
```

Start a new session and type `/codecell`: the pane opens, with what runs and on which versions.

> [!WARNING]
> Without a [sandbox](docs/permissions.md), permission rules do not see what plain code does: a `Read` deny rule does not stop `open()`.

## See what runs

`/codecell` opens a pane beside your chat: the running call with its time limit, the Python, Bun, uv and Claude Code versions, the last calls, and the options.

<img alt="Animated tour of the pane: Home with a running call, a background job and the versions; Calls; Runtimes with the tools called from code; Settings; and the command typeahead." src="docs/assets/screen-tour.gif" width="840">

<!-- Animation, five frames from a real session. Home: version 0.5.0, a Python card (running, .venv) and a TypeScript card (Bun, idle), a running call with a bar of its time limit, a background job, recent calls and the versions of Python, Bun, uv and Claude Code. Calls: two past calls. Runtimes: the same versions, sandbox on, and how often code called Read. Settings: the time limits with arrows, and how much Claude uses Code. Last frame: the prompt "/codecell s" with its suggestions. -->

The options and the main actions have commands too, and the words complete as you type:

```
/codecell status             what runs
/codecell set timeout 300    change an option
/codecell doctor             what is missing, and how to get it
```

Each call is also a card in the transcript, with its title, code and output:

<img alt="Terminal: a card with the title Count 503 lines per log service. Six lines of Python read four log files with tool('Read') and print four counts. 13k chars stayed in the code." src="docs/assets/screen-call.png" width="840">

<!-- Screenshot: a Claude Code session. The user asks for the number of lines with 503 in each file of logs/. Claude makes one Code call, drawn as a card with a title. Its Python loops over the files, calls tool('Read') for each and counts. The output is one line for each service (api 8, auth 6, billing 4, search 3). Under it: "0.6 s, 4 calls, 13k chars stayed in the code". -->

## How one call flows

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flow-dark.svg">
  <img alt="Claude writes one script. Claude Code checks it. An interpreter runs it and keeps its variables. Each tool call in the script passes the same rules. Only the printed text goes back to Claude." src="docs/assets/flow-light.svg" width="840">
</picture>

<!-- Animation in five steps: (1) Claude writes one script, (2) Claude Code checks it: deny rules, then an allow rule, auto mode or you, (3) it runs in a Python or TypeScript interpreter that keeps its variables, (4) each tool() and bash() in it passes the same rules, (5) only what the script prints goes back to Claude. A sketch, not a measurement. -->

## When to use it

| Use `Code` when                                            | Use Code Mode or Bash when                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| You want Python (your uv environment) or TypeScript on Bun | JavaScript is enough and [Code Mode](https://code.claude.com/docs/en/code-mode) starts for you: it is built in |
| Data must stay in variables across calls                   | The task is one plain command: use Bash                                                                        |
| You want the sandbox around the script itself              | You want one review for each script, whatever data its calls use                                               |

In our small test, `Code` showed no saving in total tokens, cost, time or accuracy. It put about half as much tool output into the conversation. See [the measurement](docs/code-mode.md#our-measurement).

## Compared with Code Mode

|                      | Code Mode (experimental, built in) | codecell (this mod)                                                                                                      |
| -------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Setup                | An environment variable            | A plugin, plus Python and Bun                                                                                            |
| Languages            | JavaScript                         | Python, TypeScript, JavaScript                                                                                           |
| Project packages     | Not documented                     | uv environment and `node_modules`                                                                                        |
| Sandbox              | Shell commands only                | The interpreter too, when `sandbox` is on                                                                                |
| Auto mode            | Reviews each script                | Reviews the script, then calls with run-time data. [Has a date risk](docs/permissions.md#auto-mode-and-february-16-2027) |
| Background work      | Up to 2 hours, auto or bypass mode | 1 hour by default, any mode                                                                                              |
| Gateway or proxy     | **No**                             | **Yes**                                                                                                                  |
| Non-Anthropic models | **No**                             | **Yes**                                                                                                                  |
| Subagents            | Yes, and agent-team teammates      | Yes, but [not agent-team teammates](docs/guide.md#subagents)                                                             |
| Support              | Anthropic                          | Third party. Tests run on macOS and Linux                                                                                |

Code Mode cells come from its documentation. We did not run it. [Full comparison](docs/code-mode.md).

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
