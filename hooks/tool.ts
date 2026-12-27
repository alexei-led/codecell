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

const SANDBOXED = `The process is sandboxed: writes outside the working directory and most network access fail, so use bash() for those.`

const UNSANDBOXED = `The process is not sandboxed, and permission rules do not see what plain code does. Never use it to read, change or send what a rule or the user has denied; go through tool() and bash() where a rule may apply.`

const describeTool = (
  isSandboxed: boolean,
  limits: Limits,
) => `Run Python, or TypeScript and JavaScript, in a persistent session. Variables, imports and functions stay between calls; the value of the last expression is printed.

Use this instead of Bash when a step needs a loop, parsing, filtering, counting, joining sources, or several commands that depend on each other. Do the whole step in one call and print only what you need to read.

In the code:
- language "python" (the default) runs in the project's uv environment when there is one, so installed dependencies import. "ts" runs TypeScript or JavaScript on Bun, with top-level await and the project's node_modules. Each language has its own variables.
- The standard library works directly (files, JSON, sqlite, subprocesses) in the session's working directory. ${isSandboxed ? SANDBOXED : UNSANDBOXED}
- bash(command) runs Claude Code's Bash tool, and tool(name, **input) runs any other: tool("Read", file_path=...), tool("Edit", file_path=..., old_string=..., new_string=...), tool("mcp__server__name", ...). The session's permission rules apply. Each returns the tool's text, with the structured result in .data, and raises ToolError when the call is refused or fails. In ts they are async and take an object: await tool("Read", { file_path }).
- Use bash() for git and gh. Change source files with Edit, so the user sees a diff.
- Write temporary files to tempfile.gettempdir() or os.tmpdir(): a folder of this session's own, deleted at its end. Put nothing in the project that the user did not ask for, and do not install packages: use the standard library or what the project has.
- Do not run many independent commands or tool calls one by one: use ThreadPoolExecutor or Promise.all.
- background: true is for work of minutes. It runs in a fresh interpreter, without your variables, for up to ${limits.backgroundTimeout} seconds, and returns at once; a message brings the output. jobs() lists what runs, stop(id) ends one.

Use Bash for a single plain command, such as git status or a test run.`

const inputSchema = ({ timeout, maxTimeout, backgroundTimeout }: Limits) => ({
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description:
        'Always give it: what the code does, in 3 to 8 plain words. The user reads this, not the code',
    },
    code: { type: 'string', description: 'Source to run' },
    language: {
      type: 'string',
      enum: ['python', 'ts'],
      description: 'Default python. ts also runs plain JavaScript',
    },
    timeout: {
      type: 'number',
      description: `Seconds of running time, not counting tool calls. Default ${timeout}, at most ${maxTimeout}. In the background both are ${backgroundTimeout}`,
    },
    background: {
      type: 'boolean',
      description: 'Run in a fresh interpreter and return at once',
    },
    reset: { type: 'boolean', description: 'Start a fresh interpreter first' },
  },
  required: ['code'],
})

/** The tool's entry in the list that the model gets. */
export const codeTool = (isSandboxed: boolean, limits: Limits): ToolInfo => ({
  name: TOOL,
  description: describeTool(isSandboxed, limits),
  mcp: false,
  isDeferred: false,
  runsCode: true,
  // Without it an added tool runs unasked. Also in a sandbox: Bash's auto-allow
  // depends on the mode, and a project's settings can turn it on.
  isDestructive: true,
  inputSchema: inputSchema(limits),
})
