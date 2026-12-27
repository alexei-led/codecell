# codecell and Code Mode

[Code Mode](https://code.claude.com/docs/en/code-mode) is a built-in, experimental Claude Code feature: Claude writes JavaScript that calls the tools. Checked on December 27, 2026 with Claude Code 2.1.358.

**We did not run Code Mode.** Its cells come from its documentation and the changelog. The codecell cells come from its source.

## Which one

| Use Code Mode when                                                | Use codecell when                                                                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| It starts for you and JavaScript is enough                        | You want Python, or your project's packages                                                                                                                        |
| You want no install and support from Anthropic                    | You want the sandbox around the script itself                                                                                                                      |
| Auto mode speed matters: one review for each script               | You want a check for each tool call in auto mode                                                                                                                   |
| You need Windows, long background work (2 h) or code in subagents | Code Mode is not available to you (gateway, API key helper, older model). codecell on such setups is not tested, except one non-Claude model through a local proxy |

## Comparison

|                     | Code Mode                                                                                     | codecell                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Enable              | `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, then confirm once. A project's settings cannot set it | Install the plugin from its marketplace. Needs uv or `python3`, Bun for TypeScript                                      |
| Status              | "experimental and off by default. It may change or be removed in any release"                 | Experimental mod, tested on macOS and Linux                                                                             |
| Languages           | JavaScript                                                                                    | Python, TypeScript, JavaScript                                                                                          |
| Project packages    | Not documented                                                                                | uv environment, `node_modules`. Installs nothing                                                                        |
| State between calls | Yes                                                                                           | Yes, one interpreter per language                                                                                       |
| Foreground limit    | 10 minutes                                                                                    | 120 s by default, 600 s at most, both configurable. Waits for tool calls do not count                                   |
| Background          | Up to 2 hours, auto or `bypassPermissions` mode                                               | 3600 s by default, any mode, main conversation only                                                                     |
| Esc                 | Stops the code. Changes from finished calls stay                                              | Stops the code. Python keeps variables. TypeScript loses them                                                           |
| Sandbox             | Shell commands of the code only. The JavaScript runs outside                                  | The interpreter too, when `sandbox` is on. When off, plain code is not checked                                          |
| Tool call rules     | `deny` and `ask` rules and hooks apply under the tool's name                                  | The same for `bash()` and `tool()`. Not for `open()` or `subprocess`                                                    |
| Auto mode           | Reviews each piece of code, not each tool call. Does not see run-time values                  | Checks the script and each tool call too, also in a sandbox. [Date risk](permissions.md#auto-mode-and-february-16-2027) |
| Models              | Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 or later                                           | No model check                                                                                                          |
| Providers           | Claude subscription, Console, Bedrock, Vertex, Foundry. Not through a gateway                 | Tested with one non-Claude model through a local proxy                                                                  |
| Surfaces            | Interactive terminal session                                                                  | Ran in the terminal and `claude -p`                                                                                     |
| Subagents           | Yes, add `REPL` to the `tools` list                                                           | Foreground only                                                                                                         |
| What you see        | Tool calls and diffs. Code under `Ctrl+O`                                                     | A card with title, output and facts. Code after a click                                                                 |

Sources: [Code Mode](https://code.claude.com/docs/en/code-mode), [changelog](https://code.claude.com/docs/en/changelog), [mods overview](https://code.claude.com/docs/en/plugins/mods/overview#where-mods-run).

## Our measurement

18 runs on Haiku 5.5: three tasks (log statistics, a join, a list of functions), three runs for each task, with and without the mod. Headless `claude -p`, no sandbox. Code Mode was not part of it.

| Total of 9 runs                          | Without the mod | With the mod |
| ---------------------------------------- | --------------- | ------------ |
| Correct answers                          | 9               | 9            |
| Tokens, all kinds                        | 833k            | 861k         |
| Characters of tool output in the context | 65.8k           | 31.4k        |
| Cost                                     | $0.034          | $0.032       |
| Turns and tool calls                     | 35 and 29       | 36 and 28    |
| Wall time                                | 93 s            | 88 s         |

- No saving in total tokens, cost, time or accuracy. About half the tool output entered the conversation.
- The mod adds about 1,000 tokens to each request.
- The `Code` calls in the test made no `bash()` or `tool()` call. The test compares persistent Python with Bash, not tool calls from code.
- The first grader was too strict about names (`Class.method`). The table shows the corrected result. The strict scores are 8 and 7.
- Three runs per case, small synthetic tasks, one model: an indication, not a proof. Long sessions, large data and MCP tools were not measured.

## Published evidence

These are measurements of the general pattern by others. None of them measures this mod.

| Result                              | Setup                                                                                   | Source                                                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 150,000 to 2,000 tokens             | An example MCP workflow: tools loaded on demand, data kept in code                      | [Anthropic: code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp)                            |
| 37% fewer tokens                    | Programmatic tool calling in the API, complex research tasks                            | [Anthropic: advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)                                        |
| About 38% fewer billed input tokens | A benchmark with 75 tools                                                               | [API docs: programmatic tool calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling) |
| About 8% **more** cost, same scores | Turns with one or two sequential calls (τ²-bench)                                       | Same page                                                                                                                      |
| 1.17M to about 1,000 tokens         | Tool _definitions_ of a 2,500-endpoint MCP server. This mod does not reduce definitions | [Cloudflare: Code Mode](https://blog.cloudflare.com/code-mode-mcp/)                                                            |

The gain depends on the task: it needs large results that the model does not have to read, or many calls in one step.
