# For agents

The mod already steers Claude. With `steer` set to `deny` or `hint`, it adds a short instruction to the system prompt and a note to the Bash description, and the `Code` description explains the tool. The mod also ships the [`code-patterns` skill](../skills/code-patterns/SKILL.md), which Claude loads when a step needs it.

Add a block below only if:

- Claude still uses Bash loops and long pipelines,
- you set `steer` to `off`, or
- your project has helpers that Claude does not know.

## `AGENTS.md` or `CLAUDE.md`

```markdown
## Code tool

- For a step with a loop, parsing, filtering, joining or several dependent commands, use `Code`, not Bash.
- Do the whole step in one call. Print only the answer. Keep data in variables.
- Run commands with `bash()`, not `subprocess` or a shell library, so that permission rules apply.
- Use Bash for one plain command. Change source files with Edit.
```

## Name your project helpers

One line for each helper: the import and what it does. Project code imports with no setup. Loose modules resolve from the session's working folder.

```markdown
## Helpers for the Code tool

- `from tools.db import q` : run a read-only SQL query, returns rows.
- `import { q } from "./lib/db"` : the same for TypeScript.
```

Replace the examples with your own modules. Keep the list short: list helpers that save real work.

## System prompt variant

For one session, without a file:

```sh
claude --plugin-dir <path-to>/code-tool --append-system-prompt "For a step with loops, parsing or several dependent commands, use the Code tool and print only the answer. Run commands with bash() so that permission rules apply. Project helpers: from tools.db import q (read-only SQL query)."
```
