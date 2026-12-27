# Changelog

## Unreleased

First public release.

- `Code` tool: Python and TypeScript or JavaScript in interpreters that keep their variables between calls.
- `bash()` and `tool()` call Claude Code's other tools from the code. Permission rules apply to each call.
- Each call is a card with a title. Its code folds when it is done, and a click opens it.
- Background jobs and time limits. A row by the prompt shows what runs, and a pane shows past calls and stops what runs.
- Each interpreter has its own temporary folder. The folder and leftover programs go when the interpreter ends.
- `Code` runs in the sandbox when the `sandbox` setting is on, and asks for permission there too.
