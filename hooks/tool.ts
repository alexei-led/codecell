import type { ToolSpec } from 'claude-code'
import type { Language } from '../types'
import type { Limits } from './limits'

const NAME = 'Code'

/** The name that the engine gives a registered tool. Rules and hooks go by it. */
export const TOOL = `mcp__codecell__${NAME}` as const

/** What the model gives. Its types are not checked before the mod gets it. */
export type CodeInput = {
  title?: string
  code: string
  language?: Language
  timeout?: number
  background?: boolean
  reset?: boolean
}

// The same text with and without a sandbox: a conversation keeps the one it started with.
const describeTool = (
  when: string,
  runtimes: string,
) => `Run Python, or TypeScript and JavaScript (Bun), in a persistent session: variables, imports and functions stay between calls, one set for each language, and the value of the last expression is printed.

${when}

Write terse throwaway code: no comments or wrappers, and print bare values. Quote data that goes into a command. Files that you write into the project follow its style instead.

In the code:
- bash(command) and tool(name, input) run Claude Code tools under the session's permission rules, return text with the structured result in .data, and raise ToolError on a refusal or failure. python: tool("Read", file_path=path).data["file"]["content"]. ts: (await tool("Read", { file_path })).data.file.content. Run independent calls in parallel: ThreadPoolExecutor or Promise.allSettled.
- bash(command).json() (ts: (await bash(command)).json()) parses a JSON output, also with stderr around it. Print the type and keys of one record before you use the rest, and a part of a long output, not all of it.
- batch(commands) runs shell commands in parallel, 8 at once, and returns a result for each with .ok and .code, failed ones too; stop_on_error=True (ts: {stopOnError: true}) starts no more after a failure. bash(command, check=False) (ts: {check: false}) returns a failed command the same way. In parallel: reads and checks. One at a time: edits, git and deploys.
- Run every shell command with bash(), never with subprocess or os.system: rules and hooks see only bash(). Change a file with edit(path, [(old, new), ...]) (ts: await edit(path, [[old, new], ...])): all changes, or none if an old text is not there exactly once. Write a file with tool("Write"). Not with open(), so the user sees a diff; only one same change in many files, or a new file over 10 KB, write directly, then print git diff --stat. In auto mode a command that the code spells out, as a literal or an f-string (ts: template) of constants, needs no check of its own.
- Permission rules do not see plain code: never use it to read, change or send what a rule or the user has denied, and go through tool() and bash() where a rule may apply. With the sandbox on, its outside writes and network fail: use bash().
- python runs in the project's uv environment when there is one, ts with its node_modules. Install nothing, and put nothing in the project that the user did not ask for. Temporary files go to tempfile.gettempdir() or os.tmpdir(), which is deleted for you.${runtimes && `\n- ${runtimes}`}
- Imported in python: json, re, os, sys, glob, Path, time, datetime, math, shutil, tempfile, itertools, statistics, collections, Counter, defaultdict, ThreadPoolExecutor. Bun has YAML, TOML, Glob and SQLite.
- After Esc or the time limit, python usually keeps its variables and ts loses them.
- background: true is for a test suite, build or wait of over 2 minutes. It returns at once and runs without your variables; a message brings the output. jobs() lists the runs, stop(id) ends one.`

const inputSchema = ({ timeout, maxTimeout, backgroundTimeout }: Limits) => ({
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'Always give it: 3 to 8 plain words that the user reads',
    },
    // Before the code, so that a card drawn while the call is written can name the language.
    language: { type: 'string', enum: ['python', 'ts'] },
    code: { type: 'string' },
    timeout: {
      type: 'number',
      description: `Seconds, not counting tool calls. Default ${timeout}, at most ${maxTimeout}; in the background ${backgroundTimeout}`,
    },
    background: { type: 'boolean' },
    reset: { type: 'boolean', description: 'Start a fresh interpreter first' },
  },
  required: ['language', 'code'],
})

/** What registers the tool. `when`: when to use it. */
export const codeTool = (limits: Limits, when: string, runtimes = ''): ToolSpec => ({
  name: NAME,
  description: describeTool(when, runtimes),
  isDeferred: false,
  runsCode: true,
  // Without it an added tool runs unasked. Also in a sandbox: Bash's auto-allow
  // depends on the mode, and a project's settings can turn it on.
  isDestructive: true,
  inputSchema: inputSchema(limits),
})
