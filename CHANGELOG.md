# Changelog

## 0.5.0 (2026-12-27)

First public release. It needs Claude Code 2.1.358 or later, uv or `python3`, and Bun for TypeScript.

- `Code` tool: Python and TypeScript or JavaScript in interpreters that keep their variables between calls.
- `bash()` and `tool()` call Claude Code's other tools from the code. Permission rules apply to each call.
- Each call is a card with a title. Its code folds when it is done, and a click opens it.
- Background jobs and time limits. A row by the prompt shows what runs, and a pane shows past calls and stops what runs.
- Each interpreter has its own temporary folder. The folder and leftover programs go when the interpreter ends.
- `Code` runs in the sandbox when the `sandbox` setting is on, and asks for permission there too.
- Without the sandbox, permission rules do not see what plain code does: a `Read` deny rule does not stop `open()`. Read [Permissions](https://github.com/alexei-led/codecell/blob/main/docs/permissions.md) before you allow `Code`.
