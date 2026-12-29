# Permissions and sandbox

> [!WARNING]
> Without a sandbox, permission rules do not see what plain code does. A `Read` deny rule stops `tool("Read")`, not `open()`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/permissions-dark.svg">
  <img alt="Three paths: the Code call is checked, each tool call in the code is checked, plain code is not checked and only the sandbox limits it." src="assets/permissions-light.svg" width="720">
</picture>

<!-- Picture, three parts. A, the Code call: a deny rule or hook for Code refuses it. Else an allow rule, the auto mode classifier or you (dialog) decide. Sandbox on but not available: the interpreter does not start. B, tool() and bash() in the code: they run as the agent's own call with $.agent.call, so deny rules, allow rules, classifier or dialog apply; allowed means the tool runs and the result goes to the code, refused means ToolError. C, plain code (open, subprocess, fetch): no permission check. With a sandbox, the OS limits writes and most network. Without one, no rule sees this code. The Mermaid source is docs/assets/src/permissions.mmd. -->

## The three paths

| Path                                     | Checked by                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The `Code` call                          | Deny rules and hooks for `Code`, then an allow rule, your approval or the auto mode classifier |
| `bash()` and `tool()` in the code        | The same checks as when Claude calls the tool: deny and allow rules, hooks, dialog, classifier |
| `open()`, `subprocess`, `fetch`, `Bun.$` | Nothing, except the sandbox                                                                    |

The mod makes each inner call with `$.agent.call`, as the agent's own call. It rejects arguments that would speak for you (`consent` and similar).

Before you decide, know this:

- Rules and hooks for `Bash` do not cover plain code. If you deny a command in `Bash` because it must never run, also deny `Code`, or use the sandbox. With `Code` denied, the mod no longer sends inline scripts from Bash to it. Add `Code` to the matchers of your hooks.
- `Code` in `permissions.allow` allows all plain code with no prompt, and in auto mode the classifier does not see it.
- The first call starts the Python of the project (`.python-version`, `.venv`) or Bun with the `bunfig.toml` of the project. The dialog shows the code, not these files. So allow `Code` only in a folder that you trust. To use one fixed Python, set the `python` option to an absolute path. At the start of a conversation the mod looks Python and Bun up with `command -v`, for the tool's text. That runs neither of them, and no file of the project.
- The interpreter gets the same environment variables as Bash, secrets included.

## The pane and the command

- Opening the pane runs `uv`, `bun` and `python3` with `--version`, with no prompt. It skips a program that is inside the project or the active virtual environment, and it does not run a `python` or `bun` command that you set.
- The Stats tab and `/codecell stats` run a report of the mod with `python3`, with no prompt. It skips a Python in the project or the active virtual environment, starts from `/` and loads no installed packages. It reads only the usage records.
- `/codecell set` and the Settings tab write your options. They ask first when that loses variables, and always for `python` and `bun`, which name programs. Those two are taken only at the prompt of the session or in the pane in your terminal.

## Sandbox

- The interpreter follows the `sandbox` setting of the folder. A project can change this setting in its `.claude/settings.json`.
- `Code` asks for permission in a sandbox too. `autoAllowBashIfSandboxed` is for Bash only.
- On: the interpreter is sandboxed. Writes outside the working folder and most network access fail. Use `bash()` for such a step.
- On but not available: the interpreter does not start.
- Off (the default): nothing limits plain code. The `/codecell` pane shows `sandbox off`. The tool description tells Claude not to use plain code to get what a rule denies. This is an instruction, not a control.

If you turn the sandbox on or off or change its settings, the next call restarts the interpreter. Two things keep the old limits: a background job that already runs, and an interpreter after a change of `permissions` rules. Stop the job, or reset the interpreter, in `/codecell`.

## Auto mode and February 16, 2027

Claude Code's server gives no verdict on a call of a tool that a mod adds under a plain name. Some environment variables, `DO_NOT_TRACK` among them, stop the requests below already today: see [Troubleshooting](install.md#auto-mode-asks-about-every-code-call). The mod gets a verdict by making the call again through `$.agent.call`, which uses Claude Code's own classifier requests.

Anthropic [announced conditions under which those requests end](https://code.claude.com/docs/en/auto-mode-classifier-billing#when-the-fallback-ends) from February 16, 2027 (18:00 UTC). The page does not mention mods. So expect permission prompts or denials from that date. This is our reading, not a test. Test before the date.
