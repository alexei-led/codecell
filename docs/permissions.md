# Permissions and sandbox

> [!WARNING]
> Without a sandbox, permission rules do not see what plain code does. A `Read` deny rule stops `tool("Read")`, not `open()`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/permissions-dark.svg">
  <img alt="Three paths: the Code call is checked, each tool call in the code is checked, plain code is not checked and only the sandbox limits it." src="assets/permissions-light.svg" width="720">
</picture>

<!-- Picture, three parts. A, the Code call: a deny rule or hook for Code refuses it. Else, if the sandbox lets Bash run unasked, the code runs with no prompt. Else an allow rule, the auto mode classifier or you (dialog) decide. Sandbox on but not available: the interpreter does not start. B, tool() and bash() in the code: they run as the agent's own call with $.agent.call, so deny rules, allow rules, classifier or dialog apply; allowed means the tool runs and the result goes to the code, refused means ToolError. C, plain code (open, subprocess, fetch): no permission check. With a sandbox, the OS limits writes and most network. Without one, no rule sees this code. The Mermaid source is docs/assets/src/permissions.mmd. -->

## The three paths

| Path | Checked by |
| --- | --- |
| The `Code` call | Deny rules and hooks for `Code`. Then no prompt if the sandbox lets Bash run unasked, else an allow rule, your approval or the auto mode classifier |
| `bash()` and `tool()` in the code | The same checks as when Claude calls the tool: deny and allow rules, hooks, dialog, classifier |
| `open()`, `subprocess`, `fetch`, `Bun.$` | Nothing, except the sandbox |

The mod makes each inner call with `$.agent.call`, as the agent's own call. It rejects arguments that would speak for you (`consent` and similar).

To let `Code` run without a prompt where the sandbox is off, add `Code` to `permissions.allow`. This allows all plain code. Think about that first.

## Sandbox

- The interpreter follows the `sandbox` setting of the folder, as Bash does.
- On: the interpreter is sandboxed. Writes outside the working folder and most network access fail. Use `bash()` for such a step.
- On but not available: the interpreter does not start.
- Off (the default): nothing limits plain code. The `/code-tool` pane shows `sandbox off`, and the tool description tells Claude not to use plain code to get what a rule denies. This is an instruction, not a control.

If you turn the sandbox on while an interpreter runs, the next call restarts it.

## Auto mode and February 16, 2027

Claude Code's server gives no verdict on a call of a tool that a mod adds under a plain name. The mod gets a verdict by making the call again through `$.agent.call`, which uses Claude Code's own classifier requests.

Anthropic [announced conditions under which those requests end](https://code.claude.com/docs/en/auto-mode-classifier-billing#when-the-fallback-ends) from February 16, 2027 (18:00 UTC). The page does not mention mods. So, without a sandbox, expect permission prompts or denials from that date. This is our reading, not a test. Test before the date.
