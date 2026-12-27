import type { EngineInterface, Register } from 'claude-code'
import { TOOL } from './bridge'
import {
  closeKernel,
  describe,
  type Kernel,
  openKernel,
  readSandbox,
  runCell,
  settle,
} from './kernel'
import { steer } from './steer'

const DEFAULT_TIMEOUT = 120
const MAX_TIMEOUT = 600

const SHOWN_LINES = 12
// Tab and newline are the only control characters a drawing takes.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

const SANDBOXED = `The process is sandboxed: writes outside the working directory and most network access fail, so use bash() for those.`

const UNSANDBOXED = `The process is not sandboxed, and permission rules do not see what plain Python does. Never use it to read, change or send what a rule or the user has denied; go through tool() and bash() where a rule may apply.`

const describeTool = (isSandboxed: boolean) => `Run Python in a persistent session. Variables, imports and functions stay between calls; the value of the last expression is printed.

Use this instead of Bash when a step needs a loop, parsing, filtering, counting, joining sources, or several commands that depend on each other. Do the whole step in one call and print only what you need to read.

In the code:
- It runs in the project's uv environment when there is one, so installed dependencies import.
- The standard library works directly (pathlib, json, re, sqlite3, subprocess) in the session's working directory. ${isSandboxed ? SANDBOXED : UNSANDBOXED}
- bash(command) runs Claude Code's Bash tool, and tool(name, **input) runs any other: tool("Read", file_path=...), tool("Edit", file_path=..., old_string=..., new_string=...), tool("mcp__server__name", ...). The session's permission rules apply. Each returns the tool's text as a str, with the structured result in .data, and raises ToolError when the call is refused or fails.
- Use bash() for git and gh. Change source files with Edit, so the user sees a diff.
- Independent tool calls can run in parallel with concurrent.futures.ThreadPoolExecutor.

Use Bash for a single plain command, such as git status or a test run.`

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    code: { type: 'string', description: 'Python source to run' },
    timeout: {
      type: 'number',
      description: `Seconds of running time, not counting tool calls. Default ${DEFAULT_TIMEOUT}, at most ${MAX_TIMEOUT}`,
    },
    reset: { type: 'boolean', description: 'Start a fresh interpreter first' },
  },
  required: ['code'],
}

const PROMPT = `Prefer the ${TOOL} tool to Bash whenever a step takes more than one plain command: a loop, a pipeline that parses or counts, an inline script, or commands that depend on each other. Write the whole step as Python in one ${TOOL} call and print only the answer.`

const BASH_NOTE = `Use this tool for a single plain command, such as git, a build or a test run. For loops, parsing, filtering, counting or several dependent commands, use ${TOOL} instead.`

// One kernel for the main loop and one for each subagent.
const kernels = new Map<string, Kernel>()

async function drop($: EngineInterface, key: string) {
  const kernel = kernels.get(key)

  kernels.delete(key)
  if (kernel) await closeKernel($, kernel)
}

export const register: Register = (on, options) => {
  let isUsable = true

  // Added to the list rather than registered, so its name has no mcp__ prefix.
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)

    if (listed.value === undefined) return listed

    const { isOn, isAutoAllowed } = await readSandbox($)

    return {
      value: [
        ...listed.value,
        {
          name: TOOL,
          description: describeTool(isOn),
          mcp: false,
          isDeferred: false,
          runsCode: true,
          // An added tool runs unasked without this one.
          ...(isAutoAllowed ? {} : { isDestructive: true as const }),
          inputSchema: INPUT_SCHEMA,
        },
      ],
    }
  })

  // Auto mode's server gives no verdict on the model's call of an added tool,
  // which refuses it. Made as the agent's call, it gets the local classifier.
  // Rules, settings hooks and the dialog hold as they do for the model's call.
  on('tool.call', { tool: TOOL }, async ($, e, next) => {
    if (next.origin.plugin !== 'engine') return next(e)

    const { code, timeout, reset, agentId } = e
    const ran = await $.agent.call(
      { tool: TOOL, input: { code, timeout, reset }, agentId },
      { signal: next.signal },
    )

    if (ran.deny !== undefined) return { deny: ran.deny }
    if (ran.isError) return { deny: ran.text ?? 'the call failed' }
    return { result: ran.result, context: ran.context }
  })

  // At tool.run the call has already passed the permission check.
  on('tool.run', { tool: TOOL }, async ($, e, next) => {
    const { code, timeout, reset } = e
    const key = e.agentId ?? 'main'

    const { isOn: isSandboxed } = await readSandbox($)

    let kernel = kernels.get(key)

    // Started before the user turned the sandbox on.
    const isExposed = isSandboxed && kernel?.isSandboxed === false

    // Calls arrive one at a time, so a busy kernel is one an abort left behind.
    if (
      kernel &&
      (reset || isExposed || (kernel.isBusy && !(await settle($, kernel))))
    ) {
      await drop($, key)
      kernel = undefined
    }

    if (!kernel) {
      try {
        kernel = await openKernel($, options, isSandboxed, e.agentId)
      } catch (error) {
        isUsable = false
        return {
          deny: `Python did not start: ${describe(error)}. Use Bash for this session. The user can change the Python command in the code-tool options.`,
        }
      }
      kernels.set(key, kernel)
    }

    const limit = Math.min(Math.max(timeout ?? DEFAULT_TIMEOUT, 1), MAX_TIMEOUT)

    kernel.isBusy = true
    try {
      const output = await runCell(
        $,
        kernel,
        { code, timeout: limit },
        next.signal,
      )

      if (output === undefined) {
        const isFirst = kernel.cells === 1

        await drop($, key)
        if (isFirst) isUsable = false
        return {
          deny: `The Python process exited and its variables are lost. ${kernel.errors}`.trim(),
        }
      }
      kernel.isBusy = false
      return { result: output.trimEnd() || '(no output)' }
    } catch (error) {
      if (next.signal.aborted) return { deny: 'Interrupted.' }
      await drop($, key)
      throw error
    }
  })

  on('turn.complete', async ($, e, next) => {
    const key = e.agentId ?? 'main'
    const kernel = kernels.get(key)

    if (e.agentId || (kernel?.isBusy && !(await settle($, kernel))))
      await drop($, key)
    return next(e)
  })

  // The call as code in place of its JSON.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== TOOL) return next(e)

    const { Box, Code, Text } = $.ui.resolve(e)
    const { code } = e.props.input as { code?: string }
    const lines = (code ?? '').replace(CONTROL, '').trimEnd().split('\n')
    const shown = e.props.isExpanded ? lines : lines.slice(0, SHOWN_LINES)
    const hidden = lines.length - shown.length
    const color = e.props.isRunning
      ? undefined
      : e.props.isErrored
        ? 'error'
        : 'success'

    return (
      <Box flexDirection="column">
        <Text>
          <Text color={color}>⏺</Text> <Text bold>{TOOL}</Text>
        </Text>
        <Box paddingLeft={2} flexDirection="column">
          <Code source={shown.join('\n')} language="python" />
          {hidden > 0 && <Text dimColor>… +{hidden} lines</Text>}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.props.tool !== TOOL || typeof e.props.output !== 'string')
      return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const lines = e.props.output.replace(CONTROL, '').split('\n')
    const shown = e.props.isExpanded ? lines : lines.slice(0, SHOWN_LINES)
    const hidden = lines.length - shown.length

    return (
      <Box paddingLeft={2} flexDirection="row">
        <Text dimColor>⎿ </Text>
        <Box flexDirection="column">
          <Text>{shown.join('\n')}</Text>
          {hidden > 0 && <Text dimColor>… +{hidden} lines</Text>}
        </Box>
      </Box>
    )
  })

  if (options.steer === 'off') return

  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)

    return {
      sections: [
        ...sections,
        { id: 'code-tool:prefer-code', text: PROMPT, scope: 'session' },
      ],
    }
  })

  on('tool.describe', { tool: 'Bash' }, async ($, e, next) => {
    const described = await next(e)

    return {
      ...described,
      description: `${BASH_NOTE}\n\n${described.description}`,
    }
  })

  let hints = 0

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // A subagent may not have the tool, and bash() in a cell is this mod's call.
    const isMainModel = !e.agentId && next.origin.plugin === 'engine'
    const advice = isMainModel && isUsable ? steer(e.command) : undefined

    if (advice === 'use-python' && options.steer === 'deny')
      return {
        deny: `Run this Python with ${TOOL} instead: same code, no shell quoting, and variables stay for the next call. Inside it, bash("...") runs shell commands.`,
      }

    const ran = await next(e)

    if (!advice || ran.deny !== undefined || hints++ % 5 !== 0) return ran
    return {
      ...ran,
      context: [
        ...(ran.context ?? []),
        `Next time, write a step like this as Python in one ${TOOL} call and print only the answer.`,
      ],
    }
  })
}
