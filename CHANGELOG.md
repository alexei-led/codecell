# Changelog

## 0.5.1 (2026-12-27)

- The model names the language in each `Code` call: `language` is required, and the tool's text no longer presents Python as the default. A call without it still runs as Python.
- The tool's text says which Python and Bun are here, so that the model can choose. To find out, the mod runs `--version` outside the project and reads the project's `pyvenv.cfg`, once for a conversation.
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
