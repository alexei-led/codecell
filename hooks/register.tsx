import type { EngineInterface, Register } from 'claude-code'
import { drawBand } from './band'
import { TOOL } from './bridge'
import { runCell } from './cell'
import { addJob, type Job, removeJob } from './jobs'
import {
  closeKernel,
  describe,
  emptyTally,
  type Kernel,
  type Language,
  openKernel,
  readSandbox,
} from './kernel'
import { type Limits, positive, readLimits } from './limits'
import {
  clearProblem,
  clock,
  keep,
  publish,
  readVerbose,
  restore,
  setRunning,
  setSandbox,
  stopClock,
  titleOf,
} from './live'
import { drawPane, openPane, PANE, pressKey, setFocused } from './pane'
import { drop, kernels, keyOf, LANGUAGES, lostState, settleCell } from './pool'
import { drawCall, ENDINGS } from './rows'
import { type Advice, steer } from './steer'
import { inner, outcomeOf, record, save, type Usage } from './usage'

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
- Independent tool calls can run in parallel, with ThreadPoolExecutor or Promise.all.
- background: true is for work of minutes. It runs in a fresh interpreter, without your variables, for up to ${limits.backgroundTimeout} seconds, and returns at once; a message brings the output. jobs() lists what runs, stop(id) ends one.

Use Bash for a single plain command, such as git status or a test run.`

const inputSchema = ({ timeout, maxTimeout }: Limits) => ({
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

// One call, from the tool.call around it to tool.run. Calls come one at a time.
type Run = {
  /** The model's tool_use_id: the call's row. */
  id: string
  startedAt?: number
  usage: Partial<Usage>
  refused?: string
  isJob?: boolean
}
const runs = new Map<string, Run>()

let isTurnRunning = false

/** Waits for a background job, then hands its output to the model. */
async function finishJob(
  $: EngineInterface,
  job: Job,
  timeout: number,
  usage: Partial<Usage>,
) {
  const { kernel, code, title, callId } = job
  const done = await runCell(
    $,
    kernel,
    { code, timeout },
    new AbortController().signal,
  ).catch(() => undefined)
  const runMs = Date.now() - job.startedAt
  const outcome = outcomeOf(done)
  const output = done?.output.trimEnd() || kernel.errors.trim() || '(no output)'
  const by = kernel.isStoppedByUser ? 'the user stopped it' : outcome
  const text = `Background ${TOOL} ${job.id} ended (${by}) after ${clock(runMs)}. Its output:\n\n${output}`
  const ended: Usage = {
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
  }

  removeJob(job)
  await closeKernel($, kernel)
  record(ended)
  await keep($, ended, {
    id: callId,
    jobId: job.id,
    title,
    code,
    output,
    refused: kernel.tally.refused,
  })
  await save($)
  await publish($)
  $.ui.toast(`${job.id} ${ENDINGS[outcome] ?? 'finished'} after ${clock(runMs)}`)
  if (kernel.isStoppedByUser)
    // The user knows. The model hears with their next prompt.
    await $.session.append({
      message: { type: 'user', content: [{ type: 'text', text }] },
    })
  // Into the running turn, or a turn of its own.
  else await $.prompt.submit(isTurnRunning ? { text, wait: false } : { text })
}

export const register: Register = (on, options) => {
  const limits = readLimits(options)
  // Languages whose command does not start here.
  const broken = new Set<Language>()

  const noStart = (language: Language, why: string) => {
    broken.add(language)
    return {
      deny: `${language} did not start: ${why}. Use the other language or Bash for this session. The user can change the ${language === 'ts' ? 'Bun' : 'Python'} command in the codecell options.`,
    }
  }

  // Added to the list rather than registered, so its name has no mcp__ prefix.
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)

    if (listed.value === undefined) return listed

    const { isOn, isAutoAllowed } = await readSandbox($)

    setSandbox(isOn)
    await publish($)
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

    const { title, code, language = 'python', timeout, background, reset, agentId } = e
    const key = keyOf(agentId, language)
    const startedAt = Date.now()

    const run: Run = { id: e.tool_use_id, usage: {} }

    runs.set(key, run)

    const ran = await $.agent.call(
      {
        tool: TOOL,
        input: { title, code, language, timeout, background, reset },
        agentId,
      },
      { signal: next.signal },
    )
    const endedAt = Date.now()
    const waitMs = (run.startedAt ?? endedAt) - startedAt
    const text = ran.deny ?? ran.text ?? ''

    if (!agentId) setRunning(undefined)
    // A job's own record comes when it ends.
    if (run.isJob) run.usage.waitMs = waitMs
    else {
      const usage: Usage = {
        tool: TOOL,
        language,
        codeChars: code.length,
        outputChars: text.length,
        totalMs: endedAt - startedAt,
        waitMs,
        runMs: run.startedAt && endedAt - run.startedAt,
        isSubagent: agentId !== undefined,
        ...run.usage,
        outcome: next.signal.aborted
          ? 'interrupted'
          : (run.usage.outcome ?? (run.startedAt ? 'error' : 'denied')),
      }

      record(usage)
      await keep($, usage, {
        id: run.id,
        title: titleOf(title, code),
        code,
        output: text,
        refused: run.refused,
      })
    }
    if (!next.signal.aborted) await publish($)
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
    const run: Run = runs.get(key) ?? { id: e.tool_use_id, usage: {} }
    const startedAt = Date.now()

    run.startedAt = startedAt
    run.usage.isSandboxed = isSandboxed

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
        callId: run.id,
        title: titleOf(e.title, code),
        kernel,
        language,
        code,
        startedAt,
      })

      run.isJob = true
      run.usage.language = language
      void finishJob($, job, limit, run.usage).catch(() => {})
      await publish($)
      return {
        result: `Started ${job.id} in the background. A message brings its output when it ends, so do not wait or poll for it. Its output so far is in ${kernel.output}.`,
      }
    }

    // Calls arrive one at a time, so a busy kernel is one an abort left behind.
    await settleCell($, key)

    let kernel = kernels.get(key)
    // Started before the user turned the sandbox on.
    const isExposed = isSandboxed && kernel?.isSandboxed === false

    if (kernel && (reset || isExposed)) {
      await drop($, key)
      kernel = undefined
      if (!reset) lostState.set(key, 'restarted')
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
    kernel.isStoppedByUser = false
    kernel.tally = emptyTally()
    if (!agentId)
      setRunning({
        id: run.id,
        title: titleOf(e.title, code),
        language,
        startedAt,
        tally: kernel.tally,
      })
    try {
      await publish($)

      const done = await runCell($, kernel, { code, timeout: limit }, next.signal)

      Object.assign(run.usage, {
        outcome: outcomeOf(done),
        printedBytes: done?.size,
        isSandboxed: kernel.isSandboxed,
        ...inner(kernel.tally),
      })
      run.refused = kernel.tally.refused
      if (done === undefined) {
        await drop($, key)
        return {
          deny: `The ${language} process exited and its variables are lost. ${kernel.errors}`.trim(),
        }
      }
      kernel.isBusy = false

      const reason = lostState.get(key)
      const note = reason
        ? `(The interpreter was ${reason}, so variables from earlier calls are lost.)\n`
        : ''

      lostState.delete(key)

      const ending = kernel.isStoppedByUser
        ? '\nThe user stopped this run.'
        : done.ok || done.stopped
          ? ''
          : '\n(What ran before the error stays. Fix it and run only the rest.)'

      return { result: `${note}${done.output.trimEnd() || '(no output)'}${ending}` }
    } catch (error) {
      if (next.signal.aborted) return { deny: 'Interrupted.' }
      await drop($, key)
      throw error
    }
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'codecell',
      description: 'Show running code, background jobs and past calls',
      // Stopping a cell is worth most while it runs.
      immediate: true,
    })
    await restore($)
    await readVerbose($)
    setSandbox((await readSandbox($)).isOn)
    await publish($)
    return next(e)
  })

  on('command.run', { command: 'codecell' }, async $ => {
    const { isPlaced } = await openPane($)

    return { text: isPlaced ? 'Code pane opened.' : 'The Code pane has no room here.' }
  })

  // A problem stays until the user's next prompt, not a job's message.
  on('prompt.submit', async ($, e, next) => {
    if (['composer', 'bridge', 'sdk'].includes(e.origin.kind)) {
      clearProblem()
      await publish($)
    }
    return next(e)
  })

  on('turn.start', async (_, e, next) => {
    if (!e.agentId) isTurnRunning = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) isTurnRunning = false
    for (const language of LANGUAGES) {
      const key = keyOf(e.agentId, language)

      if (e.agentId) await drop($, key)
      else await settleCell($, key)
    }
    if (!e.agentId) {
      // What an aborted call left: its row, and a clock that no longer runs.
      setRunning(undefined)
      stopClock()
      await publish($)
    }
    await save($)
    return next(e)
  })

  on('ui.render', { component: 'ToolUse' }, ($, e, next) =>
    e.props.tool === TOOL ? drawCall($, e) : next(e),
  )

  // The card holds the output too.
  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    const { Box } = $.ui.resolve(e)

    return e.props.tool === TOOL ? <Box /> : next(e)
  })

  on(
    'ui.render',
    { component: 'AbovePrompt' },
    async ($, e, next) => (await drawBand($, e)) ?? next(e),
  )

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) =>
    drawPane($, e, options, limits),
  )

  on('ui.focus', { requestId: PANE }, (_, e, next) => {
    setFocused(e.element)
    return next(e)
  })

  on('ui.key', { component: 'Pane', requestId: PANE }, ($, e, next) =>
    e.ctrl || e.meta || !pressKey($, e.key) ? next(e) : {},
  )

  on('config.set', { key: 'verbose' }, async ($, e, next) => {
    const set = await next(e)

    await readVerbose($)
    return set
  })

  let hints = 0

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // bash() in a cell is this mod's own call.
    if (next.origin.plugin !== 'engine') return next(e)

    const startedAt = Date.now()
    // A subagent may not have the tool.
    const advice = options.steer === 'off' || e.agentId ? undefined : steer(e.command)
    const language = advice === 'use-ts' ? 'ts' : 'python'
    const isRefused =
      options.steer === 'deny' && isInline(advice) && !broken.has(language)
    const ran = isRefused
      ? {
          deny: `Run this with ${TOOL} instead, language "${language}": same code, no shell quoting, and variables stay for the next call. Inside it, bash("...") runs shell commands.`,
        }
      : await next(e)

    const usage: Usage = {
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
    }

    record(usage)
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

  on('prompt.compose', async (_, e, next) => {
    const { sections } = await next(e)

    return {
      sections: [
        ...sections,
        { id: 'codecell:prefer-code', text: PROMPT, scope: 'session' },
      ],
    }
  })

  on('tool.describe', { tool: 'Bash' }, async (_, e, next) => {
    const described = await next(e)

    return {
      ...described,
      description: `${BASH_NOTE}\n\n${described.description}`,
    }
  })
}

const isInline = (advice: Advice | undefined) =>
  advice === 'use-python' || advice === 'use-ts'
