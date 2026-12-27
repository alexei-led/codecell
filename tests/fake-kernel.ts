import type { ChildPiece, On } from 'claude-code'
import { type Engine, mock } from 'claude-code/testing'

const TOOL = 'Code'

// There at run time; the engine's types, which hooks are checked against, lack it.
declare function setTimeout(done: () => void, ms: number): void

export const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

/** A kernel that makes one tool call and prints the reply it gets. */
export function fakeKernel(on: On, tool: string, input: Record<string, unknown>) {
  const sandbox = { enabled: true }
  const call = { tool, input }
  // `fails`: the process does not start. `dies`: it exits under a cell.
  // `loses`: a cell's end takes the variables with it. `hangs`: no answer to a stop.
  const process = { fails: false, dies: false, loses: false, hangs: false }
  const opened: ('in sandbox' | 'free')[] = []
  const timeouts: number[] = []
  const lines: (string | undefined)[] = []
  let cell = 0
  let wake = () => {}
  // Stands still, so that no wait for a silent kernel ends by itself.
  const clock = mock.clock(on)

  on('settings.read', () => ({ value: { sandbox: { ...sandbox } } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.open', (_, e) => {
    opened.push(e.sandbox ? 'in sandbox' : 'free')
    if (process.fails) return { deny: 'no sandbox here' }
    lines.splice(0, lines.length, JSON.stringify({ type: 'ready' }))
    return { value: {} }
  })
  on('process.close', () => {
    // Ends a read that still waits.
    lines.push(undefined)
    wake()
    return { value: undefined }
  })
  on('process.send', (_, e) => {
    const message = JSON.parse('text' in e ? String(e.text) : '')

    if (message.type === 'exec') {
      cell = message.id
      timeouts.push(message.timeout)
      // No line: the next read finds the process gone.
      lines.push(
        process.dies ? undefined : JSON.stringify({ type: 'call', id: cell, ...call }),
      )
    } else if (message.type !== 'interrupt' || !process.hangs) {
      const stopped = message.type === 'interrupt' ? 'interrupted' : undefined
      const done = JSON.stringify({
        type: 'done',
        id: cell,
        ok: !stopped,
        output: message.error ?? message.text ?? 'Stopped.',
        stopped,
        lost: process.loses,
      })

      // Late, so that it goes to the latest read: after an abort, the earlier
      // one is dead, as a real aborted call's read is.
      setTimeout(() => {
        lines.push(done)
        wake()
      }, 5)
    }
    wake()
    return { value: undefined }
  })
  on('process.read', async () => {
    while (lines.length === 0) await new Promise<void>(done => (wake = done))

    const line = lines.shift()
    const piece: ChildPiece =
      line === undefined
        ? { exit: { code: 1, signal: null } }
        : { stream: 'stdout', text: `${line}\n` }

    return { value: piece }
  })

  return { sandbox, call, process, opened, timeouts, clock }
}

/** The usage records the mod appends, as the lines it writes. */
export function usageLog(on: On) {
  const saved: string[] = []

  on('session.id', () => ({ value: 's1' }))
  on('session.turns', () => ({ value: 1 }))
  on('session.model', () => ({ value: 'm' }))
  on('process.run', (_, e) => {
    saved.push(e.init?.stdin ?? '')
    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  return saved
}

export const runCell = (
  $: Engine,
  input: { code?: string; timeout?: number; background?: boolean } = {},
) => $.tool.run({ tool: TOOL, tool_use_id: 't1', code: 'x', ...input })
