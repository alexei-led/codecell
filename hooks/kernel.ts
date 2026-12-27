import type { Child, EngineInterface, PluginOptions } from 'claude-code'
import type { Language } from '../types'

export type Kernel = {
  token: Child
  pending: string
  errors: string
  cells: number
  isBusy: boolean
  isSandboxed: boolean
  isStoppedByUser?: boolean
  agentId?: string
  /** A background job's output file. */
  output?: string
  settling?: Promise<Settled>
}

/** Whether a stopped cell's kernel lives, and still has its variables. */
export type Settled = 'kept' | 'lost' | 'gone'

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
  /** The interpreter was replaced, and its variables went with it. */
  lost?: boolean
}

type KernelMessage = { type: 'ready'; output?: string | null } | ToolRequest | Done

export const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** The settings Bash follows. On but unavailable, the kernel does not start. */
export async function readSandbox($: EngineInterface) {
  const sandbox = (await $.settings.read({ key: 'sandbox' })) as
    | { enabled?: boolean; autoAllowBashIfSandboxed?: boolean }
    | undefined
  const isOn = sandbox?.enabled === true

  return {
    isOn,
    isAutoAllowed: isOn && sandbox?.autoAllowBashIfSandboxed !== false,
  }
}

type Launch = {
  language: Language
  isSandboxed: boolean
  isJob?: boolean
  agentId?: string
}

export async function openKernel(
  $: EngineInterface,
  options: PluginOptions,
  { language, isSandboxed, isJob, agentId }: Launch,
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
    ...(isSandboxed ? { sandbox: true as const } : {}),
  })
  const kernel: Kernel = {
    token,
    pending: '',
    errors: '',
    cells: 0,
    isBusy: false,
    isSandboxed,
    agentId,
  }
  const ready = await receive($, kernel)

  if (ready?.type !== 'ready')
    throw new Error(kernel.errors.trim() || 'it exited at once')
  kernel.output = ready.output ?? undefined
  return kernel
}

export async function closeKernel($: EngineInterface, kernel: Kernel) {
  await $.process.close({ token: kernel.token }).catch(() => {})
}

export async function send($: EngineInterface, kernel: Kernel, message: Request) {
  await $.process.send({
    token: kernel.token,
    text: `${JSON.stringify(message)}\n`,
  })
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
    else kernel.errors = (kernel.errors + piece.text).slice(-2000)
  }
}

async function stopCell($: EngineInterface, kernel: Kernel): Promise<Settled> {
  try {
    await send($, kernel, { type: 'interrupt' })
    for (;;) {
      const message = await receive($, kernel)

      if (message === undefined) return 'gone'
      if (message.type === 'done') {
        if (message.id < kernel.cells) continue
        kernel.isBusy = false
        return message.lost ? 'lost' : 'kept'
      }
      await send($, kernel, {
        type: 'result',
        id: 'id' in message ? message.id : 0,
        error: 'the cell was interrupted',
      })
    }
  } catch {
    return 'gone'
  }
}

/**
 * Stops the cell an abort left running. The aborted call cannot do this: its
 * own `$` calls reject.
 */
export async function settle($: EngineInterface, kernel: Kernel) {
  kernel.settling ??= stopCell($, kernel)

  const settled = await kernel.settling

  kernel.settling = undefined
  return settled
}
