import type { EngineInterface } from 'claude-code'
import { type Caller, runTool, type ToolReply } from './bridge'
import {
  closeKernel,
  type Done,
  describe,
  type Kernel,
  receive,
  send,
  type ToolRequest,
} from './kernel'

async function answer(
  $: EngineInterface,
  kernel: Kernel,
  call: ToolRequest,
  caller: Caller,
  signal: AbortSignal,
) {
  let reply: ToolReply

  try {
    reply = await runTool($, call, caller, signal)
  } catch (error) {
    reply = { error: describe(error) }
  }
  try {
    await send($, kernel, { type: 'result', id: call.id, ...reply })
  } catch (error) {
    // Too large for the pipe, or the kernel is gone.
    await send($, kernel, {
      type: 'result',
      id: call.id,
      error: describe(error),
      // Without an answer the code would wait for good.
    }).catch(() => (signal.aborted ? undefined : closeKernel($, kernel)))
  }
}

/**
 * How the cell ended, or undefined when the kernel died under it. The tally
 * of `caller` counts its tool calls. The kernel stays busy when the call is aborted: `settle` ends it.
 */
export async function runCell(
  $: EngineInterface,
  kernel: Kernel,
  cell: { code: string; timeout: number },
  caller: Omit<Caller, 'agentId'>,
  signal: AbortSignal,
): Promise<Done | undefined> {
  const id = ++kernel.cells

  kernel.isBusy = true
  kernel.isStoppedByUser = false
  // A stopped cell takes the tool calls it still waits on with it.
  const calls = new AbortController()
  const own = { ...caller, agentId: kernel.agentId }
  const cut = () => calls.abort()

  signal.addEventListener('abort', cut)
  try {
    await send($, kernel, { type: 'exec', id, ...cell })
    for (;;) {
      const message = await receive($, kernel)

      if (message === undefined) return undefined
      if (message.type === 'call') void answer($, kernel, message, own, calls.signal)
      else if (message.type === 'done' && message.id === id) {
        kernel.isBusy = false
        return message
      }
    }
  } catch (error) {
    // An abort is the caller's to report. Anything else: the kernel is gone.
    if (signal.aborted) throw error
    return undefined
  } finally {
    signal.removeEventListener('abort', cut)
    cut()
  }
}
