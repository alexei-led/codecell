import type { EngineInterface } from 'claude-code'
import { runTool, type ToolReply } from './bridge'
import {
  describe,
  type Done,
  type Kernel,
  receive,
  send,
  type ToolRequest,
} from './kernel'

async function answer(
  $: EngineInterface,
  kernel: Kernel,
  call: ToolRequest,
  signal: AbortSignal,
) {
  let reply: ToolReply

  try {
    reply = await runTool($, call, kernel, signal)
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

/** How the cell ended, or undefined when the kernel died under it. */
export async function runCell(
  $: EngineInterface,
  kernel: Kernel,
  cell: { code: string; timeout: number },
  signal: AbortSignal,
): Promise<Done | undefined> {
  const id = ++kernel.cells
  // A stopped cell takes the tool calls it still waits on with it.
  const calls = new AbortController()
  const cut = () => calls.abort()

  signal.addEventListener('abort', cut)
  try {
    await send($, kernel, { type: 'exec', id, ...cell })
    for (;;) {
      const message = await receive($, kernel)

      if (message === undefined) return undefined
      if (message.type === 'call')
        void answer($, kernel, message, calls.signal)
      else if (message.type === 'done' && message.id === id) return message
    }
  } finally {
    signal.removeEventListener('abort', cut)
    cut()
  }
}
