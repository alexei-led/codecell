# Install

## Requirements

| Tool                             | Needed for                      | Version                     | Install                                                                         |
| -------------------------------- | ------------------------------- | --------------------------- | ------------------------------------------------------------------------------- |
| Claude Code                      | the mod                         | 2.1.358 or later            | `claude update`                                                                 |
| [uv](https://docs.astral.sh/uv/) | finds the Python of the project | tested with 0.14.0          | `brew install uv`, or `curl -LsSf https://astral.sh/uv/install.sh \| sh`        |
| Python                           | Python code                     | 3.9.6 and 3.13 ran in tests | only if uv finds none and you have no `python3`                                 |
| [Bun](https://bun.sh)            | TypeScript and JavaScript       | tested with 1.5.0           | `brew install oven-sh/bun/bun`, or `curl -fsSL https://bun.com/install \| bash` |

Without uv, the mod uses the active virtual environment, `.venv`, or `python3`. Without Bun, only Python works. The tests run on macOS and Linux. Windows is not supported.

To work on the mod, see [Development](development.md).

## Install from the marketplace

```sh
claude plugin marketplace add alexei-led/codecell
claude plugin install codecell@alexei-led-codecell
```

This installs the latest release. Claude Code does not update plugins of other marketplaces by itself: turn it on in `/plugin`, tab Marketplaces.

## Load a local copy

For one session:

```sh
claude --plugin-dir <path-to>/codecell
```

For every session, add the folder to the `env` block of `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/absolute/path/to/codecell" } }
```

The path must be absolute or start with `~`. Separate several folders with `:`. Claude Code does not read this variable from the settings of a project. See [environment variables](https://code.claude.com/docs/en/env-vars).

## Make sure that it works

1. Start a session with the mod.
2. Type `/codecell`. A pane opens, with the versions of what the mod runs. Close it with `esc`. `/codecell doctor` says what is missing.
3. Ask: `Use the Code tool to print sys.version.` A card shows the Python version and the run time.

## Update and uninstall

| Task      | Do this                                                                                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Update    | `claude plugin update codecell@alexei-led-codecell`. For a local copy, change the files: an interactive session reloads the mod, and variables are lost.                                                                                      |
| Uninstall | `claude plugin uninstall codecell@alexei-led-codecell`. For a local copy, remove `--plugin-dir` or `CLAUDE_CODE_PLUGIN_DIRS`, delete `~/.claude/plugins/data/codecell-inline` (usage records) and the `pluginConfigs` entry, if you made one. |

## Configure

Open `/config`, the Settings tab of the `/codecell` pane, or type `/codecell set <option> <value>`. All three change the same values, the options below. They are kept in your user settings, under `pluginConfigs`: the mod has no file of its own. A change reloads the mod, and variables are lost.

| Option              | Default                          | Meaning                                                                                                                                   |
| ------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `timeout`           | 120                              | Seconds of running time for a call that gives no limit. Time that waits for tool calls does not count.                                    |
| `maxTimeout`        | 600                              | The longest limit that the model can ask for, up to 1140. Claude Code ends a call after 20 minutes. Use a background job for longer work. |
| `backgroundTimeout` | 3600                             | The default and the longest limit of a background job.                                                                                    |
| `python`            | empty                            | The Python command. Empty: the environment that uv finds, else `.venv`, else `python3`.                                                   |
| `bun`               | `bun --no-install --no-env-file` | The Bun command. The flags stop Bun from fetching packages and from loading the `.env` files of the project.                              |
| `use`               | `balanced`                       | How much Claude is told to use `Code`. See [the levels](#use).                                                                            |
| `steer`             | `auto`                           | What happens to inline code in Bash. See [the table](#steer).                                                                             |

You can also give options at start, for one session:

```sh
claude --plugin-dir <path-to>/codecell --settings '{"pluginConfigs":{"codecell":{"options":{"timeout":300}}}}'
```

A project cannot set these options. Its `.claude/settings.json` and `settings.local.json` are ignored for them, also in a trusted folder. Only your user settings, `/config` and `--settings` count.

The command of the `python` and `bun` options is split at spaces and runs without a shell. Use absolute paths; `~` is not expanded.

### `use`

| Value      | Claude is told to use `Code`                                                                                                                                                    | Suits                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `low`      | only for what Bash and the other tools do badly: to compute over data, or to keep it in variables                                                                               | work where you review each command, small models    |
| `balanced` | for loops, parsing, counts, joins, many similar calls, several edits with their check, and long output. Bash for plain commands, Read for whole files, Edit for a single change | most work                                           |
| `high`     | for each step of more than one plain command                                                                                                                                    | data work, research, many tool calls                |
| `max`      | for all commands, reads and searches                                                                                                                                            | long analysis. More of the work is inside the cards |

The level sets the description of `Code`. Except for `low`, it also sets a section of the system prompt and a note on the Bash description. With `max`, more files are read by plain code, which `Read` rules do not see: use it with the [sandbox](permissions.md) on. In our test, all levels gave correct results at about the same cost. What changed was the tools that Claude chose.

### `steer`

| Value  | Inline Python or JavaScript in Bash (`python3 -c`, `node -e`, heredoc)                 |
| ------ | -------------------------------------------------------------------------------------- |
| `auto` | follows `use`: `off` for `low`, `hint` for `balanced`, `deny` for `high` and for `max` |
| `deny` | refused, with the reason                                                               |
| `hint` | runs. A hint follows when the command starts with it                                   |
| `off`  | nothing                                                                                |

`steer` does not change what Claude is told: for that, set `use`. A hint appears on the first and then on each fifth such command. When `steer` is not `off`, a Bash output over 10,000 characters gets one too, on the first and then on each fifth. Subagents get no refusals and no hints. Neither does a session that cannot run `Code`: a rule denies it, `--tools` leaves it out, or `claude -p` has no allow rule for it.

## Tune

| Symptom                                          | Change                                                        |
| ------------------------------------------------ | ------------------------------------------------------------- |
| A call stops with `time limit of 120 s`          | Raise `timeout`, or ask for a background job                  |
| A long background job stops after an hour        | Raise `backgroundTimeout`                                     |
| The model asks for more than 600 s and gets less | Raise `maxTimeout`, up to 1140, or ask for a background job   |
| Bash refuses an inline script that you want      | Set `steer` to `hint` or `off`                                |
| Claude uses Bash where you want `Code`           | Set `use` to `high` or `max`                                  |
| Claude uses `Code` where you want Bash or Edit   | Set `use` to `balanced` or `low`                              |
| The wrong Python runs, or a package is missing   | [Make libraries available](guide.md#make-a-library-available) |

## Troubleshooting

| Message or symptom                                           | Cause and fix                                                                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `python did not start: ... No Python found`                  | Install uv or `python3`.                                                                                                                                                  |
| `ts did not start: bun: command not found`                   | Install Bun, or set the `bun` option to its absolute path.                                                                                                                |
| `Auto mode couldn't check this action` for every `Code` call | An environment variable. See [below](#auto-mode-asks-about-every-code-call).                                                                                              |
| `auto mode cannot determine the safety of Code`, each time   | The gateway does not serve the reviewer model. See [below](#auto-mode-cannot-determine-the-safety-of-code).                                                               |
| Prompts or `refused` for each call                           | `Code` needs an allow rule, your approval or the auto mode classifier, in a sandbox too. See [Permissions](permissions.md).                                               |
| Variables are gone                                           | Esc in TypeScript, a reset, a changed option or sandbox setting, a new project folder, a reload or a process exit. See [lifetime](how-it-works.md#lifetime-of-variables). |
| The interpreter does not start with the sandbox on           | The sandbox is not available on this machine. Fix the sandbox, or turn the setting off.                                                                                   |
| Writes or network fail in code                               | The sandbox limits the interpreter. Use `bash()` for that step.                                                                                                           |

### Auto mode asks about every `Code` call

Claude Code's server does not check a call of a tool that a mod adds, so Claude Code checks it with a request of its own. Some environment variables stop that. Then Claude Code asks you about each `Code` call and each `bash()` or `tool()` in it, with `Auto mode couldn't check this action, so it needs your approval`. Where nobody can answer, as under `claude -p`, it refuses with `safety check cannot judge this call`.

Seen on Claude Code 2.1.358, with the variable set to `1`:

| Variable                                   | Direct to Anthropic | Through one gateway (`ANTHROPIC_BASE_URL`) |
| ------------------------------------------ | ------------------- | ------------------------------------------ |
| `DO_NOT_TRACK`                             | Fails               | Fails                                      |
| `DISABLE_TELEMETRY`                        | Fails               | Works                                      |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | Fails               | Works                                      |

In auto mode the mod keeps a line under the prompt while it sees such a variable, and adds the cause to a refusal. A permission dialog hides that line.

To fix it:

1. Find the variable. In the session, type `!echo "$DO_NOT_TRACK $DISABLE_TELEMETRY $CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"`.
2. Find what sets it: your shell files, `env` in a Claude Code `settings.json`, a launch script, or instructions that tell an agent to export it before it starts other agents.
3. To keep another tool's telemetry off, set the variable for that command only (`DO_NOT_TRACK=1 some-tool`), or use the tool's own setting.
4. Quit, and start Claude Code without the variable: `env -u DO_NOT_TRACK claude --resume`. A running session keeps the environment that it started with.

Do not allow `Code` to get past the prompts: an [allow rule](permissions.md#the-three-paths) lets all of its plain code run with no check.

### Auto mode cannot determine the safety of `Code`

`<model> is temporarily unavailable, so auto mode cannot determine the safety of Code right now` means that the review request failed. It can be an outage: try again. If it returns on every retry behind a gateway (`ANTHROPIC_BASE_URL`), the gateway does not serve the reviewer model. Bash can still work, because the server reviews it.

Claude Code [reviews with Sonnet 5 by default](https://code.claude.com/docs/en/permission-modes), then tries the model of the session. A router alias such as `my-router-auto` can fail there, although it answers your prompts.

To fix it, set the reviewer to the full ID of a Claude model that the gateway serves, in the launch command or in `env` of a Claude Code `settings.json`, and start Claude Code again:

```json
{ "env": { "CLAUDE_CODE_AUTO_MODE_MODEL": "claude-haiku-5-5" } }
```

This model decides which code runs without asking you, so choose it with care. Claude Code does not accept Sonnet 5.5 or later, or Opus 5 or later. Tested with `claude-haiku-5-5` through one gateway on Claude Code 2.1.358. These review requests [can end on February 16, 2027](permissions.md#auto-mode-and-february-16-2027).
