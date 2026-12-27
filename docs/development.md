# Development

## Layout

| Path | Content |
| --- | --- |
| `.claude-plugin/plugin.json` | Manifest and options |
| `hooks/` | The mod: TypeScript |
| `kernel/` | The interpreters: Python and Bun |
| `skills/code-patterns/` | The skill for Claude |
| `tests/` | Mod tests (`*.test.ts`) and interpreter tests (`kernels.py`) |
| `types/` | Types of the mod's stored values |
| `scripts/` | Usage report, diagrams, screenshots |
| `docs/` | These pages. `docs/design/` holds early prototypes |

## Make targets

| Target | Does |
| --- | --- |
| `make check` | Biome, Ruff, ShellCheck, `tsc`, `claude plugin validate`. Under 2 s when warm |
| `make fix` | Format and apply safe fixes |
| `make test` | The mod against Claude Code's engine, then both interpreters over their pipes |
| `make all` | `check` and `test` |

You need `bun`, `uv`, `shellcheck` and `claude`. `make` gets Biome, TypeScript, Ruff and pytest at pinned versions. The type check needs `.claude-plugin/types/`, which Claude Code writes when it loads the mod.

## Usage records

Each `Code` and `Bash` call adds one line to `~/.claude/plugins/data/code-tool*/usage.jsonl`: outcome, sizes, times, model, and the names of tools that the code called. The record holds no code, command or output. It stays on your machine. At 10 MB the older half is deleted.

```sh
uv run scripts/usage.py --days 7 --by model
```

`--by` takes `model`, `language` or `session`. The report does not measure tokens; characters are the closest number.

## Images

The pictures in `docs/assets/` describe what the code does. Change them together with the code.

| Command | Writes | Needs |
| --- | --- | --- |
| `uv run scripts/diagrams.py` | the hero and the three diagrams, light and dark | standard library |
| `uv run scripts/screenshots.py` | the four screenshots, from a real session (4 Haiku turns) | `rsvg-convert` and the JetBrains Mono font |

Look at each screenshot before you commit it. The Mermaid sources of the diagrams are in `docs/assets/src/`. Each picture in the Markdown pages has an HTML comment with the same facts as text. Change the comment with the picture.
