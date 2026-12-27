# Changelog

## Unreleased

First public release.

- `Code` tool: Python and TypeScript or JavaScript in interpreters that keep their variables between calls.
- `bash()` and `tool()` call Claude Code's other tools from the code. Permission rules apply to each call.
- Background jobs, time limits, and a `/code-tool` pane that shows and stops what runs.
- Each interpreter has its own temporary folder. The folder and leftover programs go when the interpreter ends.
- Follows the `sandbox` setting, like Bash.
