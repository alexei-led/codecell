# Developing codecell

`hooks/` is TypeScript that Claude Code's mod engine runs. `kernel/` holds the Python and Bun interpreters. [How it works](docs/how-it-works.md) maps the parts, [Development](docs/development.md) has releases and images. `skills/` and `docs/for-agents.md` are for users of the mod, not for you.

- `make fix` formats. `make all` must pass before you report.
- The tests use a fake host. After a change to a hook, the tool's text or an interpreter, also run `make smoke`: a real Haiku session, a few cents.
- A hook that throws is skipped and the call goes on without it. A hook that refuses needs `.catch`.
- The mod's `tool.call` hooks also see the calls that code makes with `tool()` and `bash()`.
