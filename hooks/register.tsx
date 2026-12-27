import type { EngineInterface, PluginOptions, Register } from 'claude-code'
import { TOOL } from './bridge'
import { runCell } from './cell'
import { addJob, type Job, removeJob } from './jobs'
import {
  closeKernel,
  describe,
  type Kernel,
  type Language,
  openKernel,
  readSandbox,
  settle,
} from './kernel'
import { type Advice, steer } from './steer'
import { inner, outcomeOf, record, save, type Usage } from './usage'

const SHOWN_LINES = 12
// Tab and newline are the only control characters a drawing takes.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

const SANDBOXED = `The process is sandboxed: writes outside the working directory and most network access fail, so use bash() for those.`

const UNSANDBOXED = `The process is not sandboxed, and permission rules do not see what plain code does. Never use it to read, change or send what a rule or the user has denied; go through tool() and bash() where a rule may apply.`

type Limits = { timeout: number; maxTimeout: number; backgroundTimeout: number }

const describeTool = (isSandboxed: boolean, limits: Limits) => `Run Python, or TypeScript and JavaScript, in a persistent session. Variables, imports and functions stay between calls; the value of the last expression is printed.

Use this instead of Bash when a step needs a loop, parsing, filtering, counting, joining sources, or several commands that depend on each other. Do the whole step in one call and print only what you need to read.

In the code:
- language "python" (the default) runs in the project's uv environment when there is one, so installed dependencies import. "ts" runs TypeScript or JavaScript on Bun, with top-level await and the project's node_modules. Each language has its own variables.
- The standard library works directly (files, JSON, sqlite, subprocesses) in the session's working directory. ${isSandboxed ? SANDBOXED : UNSANDBOXED}
- bash(command) runs Claude Code's Bash tool, and tool(name, **input) runs any other: tool("Read", file_path=...), tool("Edit", file_path=..., old_string=..., new_string=...), tool("mcp__server__name", ...). The session's permission rules apply. Each returns the tool's text, with the structured result in .data, and raises ToolError when the call is refused or fails. In ts they are async and take an object: await tool("Read", { file_path }).
- Use bash() for git and gh. Change source files with Edit, so the user sees a diff.
- Independent tool calls can run in parallel, with ThreadPoolExecutor or Promise.all.
- background: true is for work of minutes. It runs in a fresh interpreter, without your variables, for up to ${limits.backgroundTimeout} seconds, and returns at once; a message brings the output. jobs() lists what runs, stop(id) ends one.

Use Bash for a single plain command, such as git status or a test run.`

const inputSchema = ({ timeout, maxTimeout }: Limits) => ({
  type: 'object',
  properties: {
    code: { type: 'string', description: 'Source to run' },
    language: {
      type: 'string',
      enum: ['python', 'ts'],
      description: 'Default python. ts also runs plain JavaScript',
    },
    timeout: {
      type: 'number',
      description: `Seconds of running time, not counting tool calls. Default ${timeout}, at most ${maxTimeout}`,
    },
    background: {
      type: 'boolean',
      description: 'Run in a fresh interpreter and return at once',
    },
    reset: { type: 'boolean', description: 'Start a fresh interpreter first' },
  },
  required: ['code'],
})

const PROMPT = `Prefer the ${TOOL} tool to Bash whenever a step takes more than one plain command: a loop, a pipeline that parses or counts, an inline script, or commands that depend on each other. Write the whole step as code in one ${TOOL} call and print only the answer.`

const BASH_NOTE = `Use this tool for a single plain command, such as git, a build or a test run. For loops, parsing, filtering, counting or several dependent commands, use ${TOOL} instead.`

const positive = (value: unknown, otherwise: number) =>
  Number(value) > 0 ? Number(value) : otherwise

const readLimits = (options: PluginOptions): Limits => {
  const maxTimeout = positive(options.maxTimeout, 600)

  return {
    timeout: Math.min(positive(options.timeout, 120), maxTimeout),
    maxTimeout,
    backgroundTimeout: positive(options.backgroundTimeout, 3600),
  }
}

// One kernel per language for the main loop and for each subagent.
const kernels = new Map<string, Kernel>()
const LANGUAGES: Language[] = ['python', 'ts']
const keyOf = (agentId: string | undefined, language: Language) =>
  `${agentId ?? 'main'} ${language}`

// What tool.run measured, for the tool.call around it. Calls come one at a time.
type Run = { startedAt: number; usage: Partial<Usage>; isJob?: boolean }
const runs = new Map<string, Run>()

const RESTARTED =
  '(The interpreter was restarted, so variables from earlier calls are lost.)\n'

let isTurnRunning = false

async function drop($: EngineInterface, key: string) {
  const kernel = kernels.get(key)

  kernels.delete(key)
  if (kernel) await closeKernel($, kernel)
}

/** Waits for a background job, then hands its output to the model. */
async function finishJob(
  $: EngineInterface,
  job: Job,
  timeout: number,
  usage: Partial<Usage>,
) {
  const { kernel, code } = job
  const done = await runCell(
    $,
    kernel,
    { code, timeout },
    new AbortController().signal,
  ).catch(() => undefined)
  const runMs = Date.now() - job.startedAt
  const outcome = outcomeOf(done)
  const output = done?.output.trimEnd() || kernel.errors.trim() || '(no output)'
  const text = `Background ${TOOL} ${job.id} ended (${outcome}) after ${Math.round(runMs / 1000)} s. Its output:\n\n${output}`

  removeJob(job)
  await closeKernel($, kernel)
  record({
    tool: TOOL,
    codeChars: code.length,
    totalMs: runMs,
    ...usage,
    outcome,
    outputChars: text.length,
    printedBytes: done?.size,
    runMs,
    isBackground: true,
    ...inner(kernel.tally),
  })
  await save($)
  // Into the running turn, or a turn of its own.
  await $.prompt.submit(isTurnRunning ? { text, wait: false } : { text })
}

export const register: Register = (on, options) => {
  const limits = readLimits(options)
  // Languages whose command does not start here.
  const broken = new Set<Language>()

  const noStart = (language: Language, why: string) => {
    broken.add(language)
    return {
      deny: `${language} did not start: ${why}. Use the other language or Bash for this session. The user can change the ${language === 'ts' ? 'Bun' : 'Python'} command in the code-tool options.`,
    }
  }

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
          description: describeTool(isOn, limits),
          mcp: false,
          isDeferred: false,
          runsCode: true,
          // An added tool runs unasked without this one.
          ...(isAutoAllowed ? {} : { isDestructive: true as const }),
          inputSchema: inputSchema(limits),
        },
      ],
    }
  })

  // Auto mode's server gives no verdict on the model's call of an added tool,
  // which refuses it. Made as the agent's call, it gets the local classifier.
  // Rules, settings hooks and the dialog hold as they do for the model's call.
  on('tool.call', { tool: TOOL }, async ($, e, next) => {
    if (next.origin.plugin !== 'engine') return next(e)

    const { code, language = 'python', timeout, background, reset, agentId } = e
    const key = keyOf(agentId, language)
    const startedAt = Date.now()

    runs.delete(key)

    const ran = await $.agent.call(
      {
        tool: TOOL,
        input: { code, language, timeout, background, reset },
        agentId,
      },
      { signal: next.signal },
    )
    const endedAt = Date.now()
    const run = runs.get(key)
    const waitMs = (run?.startedAt ?? endedAt) - startedAt
    const text = ran.deny ?? ran.text ?? ''

    // A job's own record comes when it ends.
    if (run?.isJob) run.usage.waitMs = waitMs
    else
      record({
        tool: TOOL,
        language,
        codeChars: code.length,
        outputChars: text.length,
        totalMs: endedAt - startedAt,
        waitMs,
        runMs: run && endedAt - run.startedAt,
        isSubagent: agentId !== undefined,
        ...run?.usage,
        outcome: next.signal.aborted
          ? 'interrupted'
          : (run?.usage.outcome ?? (run ? 'error' : 'denied')),
      })
    await save($)

    if (ran.deny !== undefined) return { deny: ran.deny }
    if (ran.isError) return { deny: text || 'the call failed' }
    return { result: ran.result, context: ran.context }
  })

  // At tool.run the call has already passed the permission check.
  on('tool.run', { tool: TOOL }, async ($, e, next) => {
    const { code, language = 'python', timeout, background, reset, agentId } = e
    const key = keyOf(agentId, language)
    const { isOn: isSandboxed } = await readSandbox($)
    const run: Run = { startedAt: Date.now(), usage: { isSandboxed } }

    runs.set(key, run)

    if (background) {
      if (agentId)
        return {
          deny: 'Background runs are for the main conversation only. Run this in the foreground.',
        }

      let kernel: Kernel

      try {
        kernel = await openKernel($, options, {
          language,
          isSandboxed,
          isJob: true,
        })
      } catch (error) {
        return noStart(language, describe(error))
      }

      const { backgroundTimeout } = limits
      const limit = Math.min(positive(timeout, backgroundTimeout), backgroundTimeout)
      const job = addJob({
        kernel,
        language,
        code,
        startedAt: run.startedAt,
      })

      run.isJob = true
      run.usage.language = language
      void finishJob($, job, limit, run.usage).catch(() => {})
      return {
        result: `Started ${job.id} in the background. A message brings its output when it ends, so do not wait or poll for it. Its output so far is in ${kernel.output}.`,
      }
    }

    let kernel = kernels.get(key)
    let note = ''

    if (kernel) {
      // Calls arrive one at a time, so a busy kernel is one an abort left behind.
      const isAlive = !kernel.isBusy || (await settle($, kernel))
      // Started before the user turned the sandbox on.
      const isExposed = isSandboxed && !kernel.isSandboxed

      if (reset || isExposed || !isAlive) {
        await drop($, key)
        kernel = undefined
        if (!reset) note = RESTARTED
      } else if (kernel.hasLostState) note = RESTARTED
    }

    if (!kernel) {
      try {
        kernel = await openKernel($, options, { language, isSandboxed, agentId })
      } catch (error) {
        if (next.signal.aborted) return { deny: 'Interrupted.' }
        return noStart(language, describe(error))
      }
      kernels.set(key, kernel)
    }

    const limit = Math.min(positive(timeout, limits.timeout), limits.maxTimeout)

    kernel.isBusy = true
    try {
      const done = await runCell(
        $,
        kernel,
        { code, timeout: limit },
        next.signal,
      )

      Object.assign(run.usage, {
        outcome: outcomeOf(done),
        printedBytes: done?.size,
        isSandboxed: kernel.isSandboxed,
        ...inner(kernel.tally),
      })
      if (done === undefined) {
        await drop($, key)
        return {
          deny: `The ${language} process exited and its variables are lost. ${kernel.errors}`.trim(),
        }
      }
      kernel.isBusy = false
      kernel.hasLostState = false
      return { result: note + (done.output.trimEnd() || '(no output)') }
    } catch (error) {
      if (next.signal.aborted) return { deny: 'Interrupted.' }
      await drop($, key)
      throw error
    }
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) isTurnRunning = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) isTurnRunning = false
    for (const language of LANGUAGES) {
      const key = keyOf(e.agentId, language)
      const kernel = kernels.get(key)

      if (e.agentId || (kernel?.isBusy && !(await settle($, kernel))))
        await drop($, key)
    }
    await save($)
    return next(e)
  })

  // The call as code in place of its JSON.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== TOOL) return next(e)

    const { Box, Code, Text } = $.ui.resolve(e)
    const { code, language, background } = e.props.input as {
      code?: string
      language?: string
      background?: boolean
    }
    const kind = [language, background && 'background'].filter(Boolean)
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
          {kind.length > 0 && <Text dimColor> {kind.join(' · ')}</Text>}
        </Text>
        <Box paddingLeft={2} flexDirection="column">
          <Code
            source={shown.join('\n')}
            language={language === 'ts' ? 'typescript' : 'python'}
          />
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

  let hints = 0

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // bash() in a cell is this mod's own call.
    if (next.origin.plugin !== 'engine') return next(e)

    const startedAt = Date.now()
    // A subagent may not have the tool.
    const advice =
      options.steer === 'off' || e.agentId ? undefined : steer(e.command)
    const language = advice === 'use-ts' ? 'ts' : 'python'
    const isRefused =
      options.steer === 'deny' && isInline(advice) && !broken.has(language)
    const ran = isRefused
      ? {
          deny: `Run this with ${TOOL} instead, language "${language}": same code, no shell quoting, and variables stay for the next call. Inside it, bash("...") runs shell commands.`,
        }
      : await next(e)

    record({
      tool: 'Bash',
      outcome: next.signal.aborted
        ? 'interrupted'
        : ran.deny !== undefined
          ? 'denied'
          : ran.isError
            ? 'error'
            : 'ok',
      codeChars: e.command.length,
      outputChars: (ran.deny ?? ran.text ?? '').length,
      totalMs: Date.now() - startedAt,
      isSubagent: e.agentId !== undefined,
      advice,
    })
    await save($)

    if (!advice || ran.deny !== undefined || hints++ % 5 !== 0) return ran
    return {
      ...ran,
      context: [
        ...(ran.context ?? []),
        `Next time, write a step like this as code in one ${TOOL} call and print only the answer.`,
      ],
    }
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
}

const isInline = (advice: Advice | undefined) =>
  advice === 'use-python' || advice === 'use-ts'
