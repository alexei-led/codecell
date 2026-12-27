import type { Child, EngineInterface, PluginOptions } from 'claude-code'
import { runTool, type ToolReply, type ToolRequest } from './bridge'

export type Kernel = {
  token: Child
  pending: string
  errors: string
  cells: number
  isBusy: boolean
  isSandboxed: boolean
  agentId?: string
  settling?: Promise<boolean>
}

type KernelMessage =
  | ToolRequest
  | { type: 'done'; id: number; output: string; ok: boolean }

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

export async function openKernel(
  $: EngineInterface,
  options: PluginOptions,
  isSandboxed: boolean,
  agentId?: string,
): Promise<Kernel> {
  const { CLAUDE_PLUGIN_ROOT } = await $.process.hookEnv()
  const python = String(options.python).trim().split(/\s+/)
  const { token } = await $.process.open({
    argv: [...python, '-u', `${CLAUDE_PLUGIN_ROOT}/kernel/python.py`],
    ...(isSandboxed ? { sandbox: true as const } : {}),
  })

  return {
    token,
    pending: '',
    errors: '',
    cells: 0,
    isBusy: false,
    isSandboxed,
    agentId,
  }
}

export async function closeKernel($: EngineInterface, kernel: Kernel) {
  await $.process.close({ token: kernel.token }).catch(() => {})
}

async function send($: EngineInterface, kernel: Kernel, message: object) {
  await $.process.send({
    token: kernel.token,
    text: `${JSON.stringify(message)}\n`,
  })
}

/** The kernel's next message, or undefined once it has exited. */
async function receive(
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

async function answer(
  $: EngineInterface,
  kernel: Kernel,
  call: ToolRequest,
  signal: AbortSignal,
) {
  let reply: ToolReply

  try {
    reply = await runTool($, call, kernel.agentId, signal)
  } catch (error) {
    reply = { error: describe(error) }
  }
  try {
    await send($, kernel, { type: 'result', id: call.id, ...reply })
  } catch (error) {
    // Too large for the pipe, or the kernel is gone.
    const failed = { type: 'result', id: call.id, error: describe(error) }

    await send($, kernel, failed).catch(() => {})
  }
}

/** The cell's output, or undefined when the kernel died under it. */
export async function runCell(
  $: EngineInterface,
  kernel: Kernel,
  cell: { code: string; timeout: number },
  signal: AbortSignal,
): Promise<string | undefined> {
  const id = ++kernel.cells

  await send($, kernel, { type: 'exec', id, ...cell })
  for (;;) {
    const message = await receive($, kernel)

    if (message === undefined) return undefined
    if (message.type === 'call') void answer($, kernel, message, signal)
    else if (message.id === id) return message.output
  }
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
        return true
      }
      await send($, kernel, {
        type: 'result',
        id: message.id,
        error: 'the cell was interrupted',
      })
    }
  } catch {
    return false
  }
}

/**
 * Stops the cell an abort left running; its variables stay. False when the
 * kernel is gone. The aborted call cannot do this: its own `$` calls reject.
 */
export async function settle($: EngineInterface, kernel: Kernel) {
  kernel.settling ??= stopCell($, kernel)

  const isAlive = await kernel.settling

  kernel.settling = undefined
  return isAlive
}
