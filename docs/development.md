# Development

## Layout

| Path                         | Content                                                      |
| ---------------------------- | ------------------------------------------------------------ |
| `.claude-plugin/plugin.json` | Manifest and options                                         |
| `hooks/`                     | The mod: TypeScript                                          |
| `kernel/`                    | The interpreters: Python and Bun                             |
| `skills/code-patterns/`      | The skill for Claude                                         |
| `tests/`                     | Mod tests (`*.test.ts`) and interpreter tests (`kernels.py`) |
| `types/`                     | Types of the mod's stored values                             |
| `scripts/`                   | Usage report, diagrams, screenshots                          |
| `docs/`                      | These pages                                                  |

## Make targets

| Target       | Does                                                                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `make check` | Biome, Ruff, ty, ShellCheck, shfmt, Prettier for Markdown, `tsc`, `claude plugin validate`, links in the docs, workflows. Under 3 s when warm                                                                                                    |
| `make fix`   | Format and apply safe fixes                                                                                                                                                                                                                      |
| `make test`  | The mod against Claude Code's engine, then both interpreters over their pipes                                                                                                                                                                    |
| `make all`   | `check` and `test`                                                                                                                                                                                                                               |
| `make smoke` | Opt-in: two short sessions of real Claude Code, to see that a deny rule and a hook's refusal hold, that `edit()`, `.json()`, exit codes and long outputs work, and that subagents get `Code` and the output of their jobs. Uses some Haiku turns |
| `make hooks` | Turn on the pre-commit hook in this clone: gitleaks scans the staged changes for secrets                                                                                                                                                         |

You need `bun`, `uv` and `claude`. `make` gets the other tools at pinned versions, and Renovate updates the pins. The type check uses `.claude-plugin/types/`, which Claude Code writes when it loads the mod. Without it, `scripts/types.sh` gets the types that Anthropic publishes.

## Release

The version is in `.claude-plugin/plugin.json` and nowhere else.

1. Run `make smoke`. CI has no Claude login, so only this tests the mod against the real engine.
2. On a branch, run `python3 scripts/release.py prepare X.Y.Z`. It sets the version and dates the `Unreleased` section of the changelog. It refuses when nothing that users run has changed since the last tag.
3. Merge the pull request.
4. Tag the merge commit and push the tag: `git tag -s vX.Y.Z -m vX.Y.Z <commit>`, then `git push origin vX.Y.Z`.
5. Approve the `release` environment when the checks pass.

The workflow makes the GitHub release with an attested archive, then moves the `stable` branch. The marketplace installs from `stable`, so nobody gets a version before its checks passed.

## Usage records

Each `Code` and `Bash` call adds one line to `~/.claude/plugins/data/codecell*/usage.jsonl`: outcome, sizes, times, model, permission mode, version, the name of the project's folder, the class of an error from a fixed list, and the names of tools that the code called. The record holds no code, command or output. It stays on your machine. At 10 MB the older half is deleted.

```sh
uv run scripts/usage.py --days 7 --by project
```

`--by` takes `model`, `language`, `mode`, `session`, `project` or `version`. `--json` prints the summary that the Stats tab draws. The report does not measure tokens; characters are the closest number.

## Images

The pictures in `docs/assets/` describe what the code does. Change them together with the code.

| Command                         | Writes                                                                 | Needs                                                |
| ------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------- |
| `uv run scripts/diagrams.py`    | the hero, the call flow and the three diagrams, light and dark         | standard library                                     |
| `uv run scripts/screenshots.py` | six screenshots and the pane tour, from a real session (5 Haiku turns) | `rsvg-convert`, `ffmpeg` and the JetBrains Mono font |

Look at each screenshot before you commit it. The Mermaid sources of the diagrams are in `docs/assets/src/`. Each picture in the Markdown pages has an HTML comment with the same facts as text. Change the comment with the picture.
