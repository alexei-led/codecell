import type { MatchedHook, PluginOptions } from 'claude-code'
import type { Language } from '../types'
import { explain } from './automode'
import { startJob } from './background'
import { cutNote, emptyTally, refusedNote, type Tally } from './bridge'
import { runCell } from './cell'
import type { Job } from './jobs'
import { describe, type Kernel, lastWords, readSandbox } from './kernel'
import { type Limits, limitFor } from './limits'
import { keep, publish, setRunning } from './live'
import { acquire, drop, keyOf, LANGUAGES, takeLost } from './pool'
import { titleOf } from './text'
import { TOOL } from './tool'
import { errorKind, inner, outcomeOf, record, save, type Usage } from './usage'

type CallHook = Parameters<MatchedHook<'tool.call', { tool: typeof TOOL }>>
type RunHook = Parameters<MatchedHook<'tool.run', { tool: typeof TOOL }>>

/** `broken`: languages whose command does not start here. */
export type Setup = {
  options: PluginOptions
  limits: Limits
  broken: Set<Language>
  /** False under `claude -p` and the SDK. */
  isInteractive: boolean
}

// One call, from the tool.call around it to tool.run. Calls come one at a time.
type Run = {
  /** The model's tool_use_id: the call's row. */
  id: string
  startedAt?: number
  usage: Partial<Usage>
  /** Counts while the code runs, so that an aborted call has it too. */
  tally?: Tally
  isJob?: boolean
}
const runs = new Map<string, Run>()

function noStart({ broken }: Setup, language: Language, why: string) {
  broken.add(language)
  return {
    deny: `${language} did not start: ${why}. Use the other language or Bash for this session. The user can change the ${language === 'ts' ? 'Bun' : 'Python'} command in the codecell options.`,
  }
}

/** What is wrong with an input. The engine does not hold an added tool's to its schema. */
function problemIn({
  title,
  code,
  language = 'python',
  background,
  reset,
}: CallHook[1]): string | undefined {
  if (typeof code !== 'string') return '"code" is missing: the source to run.'
  if (!LANGUAGES.includes(language)) return 'language is "python" or "ts".'
  if (typeof (title ?? '') !== 'string') return 'title is a string.'
  if ([background, reset].some(flag => typeof (flag ?? false) !== 'boolean'))
    return 'background and reset are true or false.'
  return undefined
}

/**
 * The model's call. Auto mode's server gives no verdict on the model's call of an
 * added tool, which refuses it. Made as the agent's call, it gets the local
 * classifier. Rules, settings hooks and the dialog hold as they do for the model's call.
 */
export async function callCode($: CallHook[0], e: CallHook[1], next: CallHook[2]) {
  if (next.origin.plugin !== 'engine') return next(e)

  const { title, code, language = 'python', timeout, background, reset, agentId } = e
  const problem = problemIn(e)

  if (problem) return { deny: problem }

  const key = keyOf(agentId, language)
  const startedAt = Date.now()

  const run: Run = { id: e.tool_use_id, usage: {} }

  runs.set(key, run)

  const ran = await $.agent
    .call(
      {
        tool: TOOL,
        input: { title, code, language, timeout, background, reset },
        agentId,
      },
      { signal: next.signal },
    )
    // A hook's refusal rejects. Thrown on, the engine would run the call without this hook.
    .catch(error => ({ deny: describe(error) }))
    // A later tool.run without this hook around it starts its own.
    .finally(() => {
      if (runs.get(key) === run) runs.delete(key)
    })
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
      ...(run.tally && inner(run.tally)),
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
      tally: run.tally,
    })
  }
  if (!next.signal.aborted) await publish($)
  await save($)

  if (ran.deny !== undefined) return { deny: await explain($, ran.deny) }
  if (ran.isError) return { deny: text || 'the call failed' }
  return { result: ran.result, context: ran.context }
}

/** The call has passed the permission check: runs it, or starts it as a job. */
export async function runCode(
  $: RunHook[0],
  e: RunHook[1],
  next: RunHook[2],
  setup: Setup,
) {
  const { options, limits, isInteractive } = setup
  const { code, language = 'python', timeout, background, reset, agentId } = e
  const key = keyOf(agentId, language)
  const sandbox = await readSandbox($)
  const run: Run = runs.get(key) ?? { id: e.tool_use_id, usage: {} }
  const startedAt = Date.now()

  run.startedAt = startedAt
  run.usage.isSandboxed = sandbox !== undefined

  if (background) {
    let job: Job

    try {
      job = await startJob($, options, {
        callId: run.id,
        agentId,
        title: titleOf(e.title, code),
        language,
        code,
        startedAt,
        sandbox,
        timeout: limitFor(limits, timeout, true),
        usage: run.usage,
      })
    } catch (error) {
      if (next.signal.aborted) return { deny: 'Interrupted.' }
      return noStart(setup, language, describe(error))
    }

    setup.broken.delete(language)
    run.isJob = true
    await publish($)
    return {
      result: `Started ${job.id} in the background. A message brings its output when it ends, so do not wait or poll for it. Its output so far is in ${job.kernel.output}.${isInteractive ? '' : ' It ends with the session. If the session ends with your answer, as under claude -p, run this in the foreground instead.'}`,
    }
  }

  let kernel: Kernel

  try {
    kernel = await acquire($, options, { language, agentId, sandbox, reset })
  } catch (error) {
    if (next.signal.aborted) return { deny: 'Interrupted.' }
    return noStart(setup, language, describe(error))
  }

  const limit = limitFor(limits, timeout)
  const tally = emptyTally()

  setup.broken.delete(language)
  run.tally = tally

  if (!agentId)
    setRunning({
      id: run.id,
      title: titleOf(e.title, code),
      language,
      startedAt,
      // The interpreter is up: its clock for the limit starts now.
      execAt: Date.now(),
      limit,
      tally,
    })
  try {
    // The cell starts first, so that the redraw finds its interpreter busy.
    const [done] = await Promise.all([
      runCell($, kernel, { code, timeout: limit }, tally, next.signal),
      publish($),
    ])

    const outcome = outcomeOf(done, kernel)

    Object.assign(run.usage, {
      outcome,
      errorKind: outcome === 'error' ? errorKind(done?.error) : undefined,
      printedBytes: done?.size,
      isSandboxed: kernel.sandbox !== undefined,
    })
    if (!done || done.lost) await drop($, key)
    if (!done) {
      const why = kernel.isStoppedByUser
        ? 'The user stopped this run. It did not answer, so its'
        : `The ${language} process ended, and its`
      // Nobody reads from an idle one, so its end shows only now.
      const said =
        lastWords(kernel) ||
        (kernel.cells > 1 ? 'It can have ended before this code ran.' : '')

      return {
        deny: `${why} variables are lost. The next call starts a new one. ${said}`.trim(),
      }
    }

    const reason = takeLost(key)
    const note = reason
      ? `(The interpreter was ${reason}, so variables from earlier calls are lost.)\n`
      : ''

    const ending = kernel.isStoppedByUser
      ? '\nThe user stopped this run.'
      : done.ok || done.stopped || done.lost
        ? ''
        : '\n(What ran before the error stays. Fix it and run only the rest.)'

    const output = done.output.trimEnd() || '(no output)'

    return {
      result: `${note}${output}${cutNote(tally)}${refusedNote(tally, output)}${ending}`,
    }
  } catch (error) {
    if (next.signal.aborted) return { deny: 'Interrupted.' }
    // Thrown, the engine would tell the model that no hook answered.
    await drop($, key)
    return { deny: `The call failed: ${describe(error)}` }
  }
}
