import type { Child, EngineInterface, PluginOptions } from 'claude-code'
import type { Language } from '../types'
import type { Names } from './literals'

export type Kernel = {
  token: Child
  pending: string
  errors: string
  cells: number
  isBusy: boolean
  /** The sandbox settings it started with. Undefined without a sandbox. */
  sandbox?: string
  /** The session's project folder when it started. */
  root: string
  /** Which interpreter it is, as it said when it started. */
  runtime?: { version: string; path?: string }
  /** What reviewed code has set variables to, as far as it spells that out. */
  names: Names
  isStoppedByUser?: boolean
  /** It did not answer a stop, which ended it. */
  isKilled?: boolean
  agentId?: string
  /** A background job's output file. */
  output?: string
  settling?: Promise<boolean>
  /** Settles once all that was sent has gone out. */
  sent?: Promise<unknown>
}

/** What the mod sends. python.py describes both directions. */
export type Request =
  | { type: 'exec'; id: number; code: string; timeout: number }
  | { type: 'interrupt' }
  | { type: 'result'; id: number; text?: string; data?: unknown; saved?: string }
  | { type: 'result'; id: number; error: string }

export type ToolRequest = {
  type: 'call'
  id: number
  tool: string
  input: Record<string, unknown>
}

export type Done = {
  type: 'done'
  id: number
  output: string
  ok: boolean
  /** Bytes printed, before the kernel cut them. */
  size: number
  stopped?: 'timeout' | 'interrupted' | null
  /** The variables are gone, and the kernel is of no more use. */
  lost?: boolean
  /** The class of the error that ended the code. */
  error?: string | null
}

type Ready = {
  type: 'ready'
  output?: string | null
  version?: string
  path?: string
}

type KernelMessage = Ready | ToolRequest | Done

export const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/**
 * The sandbox settings, which Bash follows too, or undefined when it is off. On but
 * unavailable, the kernel does not start.
 */
export async function readSandbox($: EngineInterface) {
  const sandbox = (await $.settings.read({ key: 'sandbox' })) as
    | { enabled?: boolean }
    | undefined

  return sandbox?.enabled === true ? JSON.stringify(sandbox) : undefined
}

type Launch = {
  language: Language
  sandbox: string | undefined
  root: string
  isJob?: boolean
  agentId?: string
}

// uv and a cold disk can take seconds.
const START_MS = 60_000
// Past the 5 s that python.py gives a cell to unwind.
const STOP_MS = 7000

/** What `work` gives, or undefined after `ms`: a kernel can stay silent for good. */
async function within<T>($: EngineInterface, ms: number, work: Promise<T>) {
  const late = new AbortController()

  try {
    return await Promise.race([
      work,
      $.clock.sleep(ms, { signal: late.signal }).then(() => undefined),
    ])
  } finally {
    late.abort()
  }
}

export async function openKernel(
  $: EngineInterface,
  options: PluginOptions,
  { language, sandbox, root, isJob, agentId }: Launch,
): Promise<Kernel> {
  const { CLAUDE_PLUGIN_ROOT } = await $.process.hookEnv()
  const folder = `${CLAUDE_PLUGIN_ROOT}/kernel`
  const option = options[language === 'ts' ? 'bun' : 'python']
  const command = String(option ?? '')
    .split(/\s+/)
    .filter(Boolean)
  const python = command.length > 0 ? [...command, '-u'] : ['sh', `${folder}/python.sh`]
  const { token } = await $.process.open({
    argv: [
      'sh',
      `${folder}/start.sh`,
      ...(language === 'ts'
        ? ['sh', `${folder}/bun.sh`, ...command, `${folder}/bun.ts`]
        : [...python, `${folder}/python.py`]),
    ],
    ...(isJob ? { env: { CODECELL_JOB: '1' } } : {}),
    ...(sandbox ? { sandbox: true as const } : {}),
  })
  const kernel: Kernel = {
    token,
    pending: '',
    errors: '',
    cells: 0,
    isBusy: false,
    sandbox,
    root,
    agentId,
    names: new Map(),
  }

  try {
    const ready = await within($, START_MS, receive($, kernel))

    if (ready?.type !== 'ready')
      throw new Error(kernel.errors.trim() || 'it exited or gave no answer')
    kernel.output = ready.output ?? undefined
    if (ready.version) kernel.runtime = { version: ready.version, path: ready.path }
    return kernel
  } catch (error) {
    await closeKernel($, kernel)
    throw error
  }
}

/**
 * Why the kernel ended, as far as it said, and the end of what its cell had printed.
 * python.py's last timer lists every thread. start.sh adds the output.
 */
export function lastWords({ errors }: Kernel) {
  const [said = '', ...printed] = errors.split(/^--- printed ---\n/m)
  const [at] = /"<cell \d+>", line \d+/.exec(said) ?? []
  const why =
    said.includes('(most recent call first)') && at
      ? `The code blocked Python past its time limit, at ${at}.`
      : said.trim()
  const output = printed.join('').trimEnd()

  return [why, output && `The end of what it had printed:\n${output}`]
    .filter(Boolean)
    .join('\n')
}

// Kernels not known to be closed: the `$` calls of an aborted call reject.
const unclosed = new Set<Kernel>()

export async function closeKernel($: EngineInterface, kernel: Kernel) {
  unclosed.add(kernel)
  await $.process.close({ token: kernel.token }).then(
    () => unclosed.delete(kernel),
    () => {},
  )
}

/** Closes what aborted calls could not. One try: some have ended by themselves. */
export async function closeLeft($: EngineInterface) {
  const left = [...unclosed]

  unclosed.clear()
  await Promise.all(left.map(({ token }) => $.process.close({ token }).catch(() => {})))
}

/** One message at a time, since the engine rejects a send when too many wait. */
export function send($: EngineInterface, kernel: Kernel, message: Request) {
  const text = `${JSON.stringify(message)}\n`
  const sent = (kernel.sent ?? Promise.resolve()).then(() =>
    $.process.send({ token: kernel.token, text }),
  )

  kernel.sent = sent.catch(() => {})
  return sent
}

/** The kernel's next message, or undefined once it has exited. */
export async function receive(
  $: EngineInterface,
  kernel: Kernel,
): Promise<KernelMessage | undefined> {
  for (;;) {
    const end = kernel.pending.indexOf('\n')

    if (end >= 0) {
      const line = kernel.pending.slice(0, end)

      kernel.pending = kernel.pending.slice(end + 1)
      return JSON.parse(line) as KernelMessage
    }

    const piece = await $.process.read({ token: kernel.token })

    if ('exit' in piece) return undefined
    if (!('text' in piece)) continue
    if (piece.stream === 'stdout') kernel.pending += piece.text
    else kernel.errors = (kernel.errors + piece.text).slice(-12_000)
  }
}

/**
 * The user's or the code's stop. A kernel that does not answer it is ended, by a
 * signal: start.sh then still hands over what the cell printed.
 */
export async function interrupt($: EngineInterface, kernel: Kernel) {
  const { cells, token } = kernel

  // First, since a blocked kernel can hold up the send.
  $.clock.after(STOP_MS, () => {
    if (!kernel.isBusy || kernel.cells !== cells) return
    kernel.isKilled = true
    void $.process
      .signal({ token, signal: 'SIGTERM' })
      .catch(() => closeKernel($, kernel))
  })
  await send($, kernel, { type: 'interrupt' })
}

async function stopCell($: EngineInterface, kernel: Kernel) {
  try {
    await send($, kernel, { type: 'interrupt' })
    for (;;) {
      const message = await receive($, kernel)

      if (message === undefined) return false
      if (message.type === 'done') {
        if (message.id < kernel.cells) continue
        kernel.isBusy = false
        return !message.lost
      }
      await send($, kernel, {
        type: 'result',
        id: 'id' in message ? message.id : 0,
        error: 'the cell was interrupted',
      })
    }
  } catch {
    return false
  }
}

/**
 * Stops the cell an abort left running. The aborted call cannot do this: its
 * own `$` calls reject. False when the variables are gone, or when no answer comes:
 * code can block the kernel, and an abort can land before the cell got there.
 */
export async function settle($: EngineInterface, kernel: Kernel) {
  // It rejects when the call that waits here is aborted too.
  kernel.settling ??= within($, STOP_MS, stopCell($, kernel)).then(Boolean, () => false)

  const isKept = await kernel.settling

  kernel.settling = undefined
  return isKept
}
