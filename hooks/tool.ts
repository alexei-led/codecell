import type { ToolInfo } from 'claude-code'
import type { Limits } from './limits'

export const TOOL = 'Code'

declare module 'claude-code' {
  interface BuiltinToolInputs {
    Code: {
      title?: string
      code: string
      language?: 'python' | 'ts'
      timeout?: number
      background?: boolean
      reset?: boolean
    }
  }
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
- batch(commands) runs shell commands in parallel, 8 at once, and returns a result for each with .ok and .code, failed ones too; stop_on_error=True (ts: {stopOnError: true}) starts no more after a failure. bash(command, check=False) (ts: {check: false}) returns a failed command the same way. In parallel: reads and checks. One at a time: edits, git and deploys.
- Run every shell command with bash(), never with subprocess or os.system: rules and hooks see only bash(). Change files with tool("Read"), then tool("Edit") or tool("Write"), not open(), so the user sees a diff; only for one same change in many files write them directly, then print git diff --stat.
- Permission rules do not see plain code: never use it to read, change or send what a rule or the user has denied, and go through tool() and bash() where a rule may apply. With the sandbox on, its outside writes and network fail: use bash().
- python runs in the project's uv environment when there is one, ts with its node_modules. Install nothing, and put nothing in the project that the user did not ask for. Temporary files go to tempfile.gettempdir() or os.tmpdir().${runtimes && `\n- ${runtimes}`}
- Built in: JSON and SQLite; in python also CSV and statistics; in ts also YAML, TOML and Glob. python has json, re, os, glob and Path imported.
- After Esc or the time limit, python usually keeps its variables and ts loses them.
- background: true returns at once and runs without your variables; a message brings the output. jobs() lists the runs, stop(id) ends one.`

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

/** The tool's entry in the list that the model gets. `when`: when to use it. */
export const codeTool = (limits: Limits, when: string, runtimes = ''): ToolInfo => ({
  name: TOOL,
  description: describeTool(when, runtimes),
  mcp: false,
  isDeferred: false,
  runsCode: true,
  // Without it an added tool runs unasked. Also in a sandbox: Bash's auto-allow
  // depends on the mode, and a project's settings can turn it on.
  isDestructive: true,
  inputSchema: inputSchema(limits),
})
