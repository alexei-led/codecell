import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const TOOL = 'Code'

/** A kernel that makes one tool call and prints the reply it gets. */
export function fakeKernel(on: On, tool: string, input: Record<string, unknown>) {
  const sandbox = { enabled: true }
  const opened: ('in sandbox' | 'free')[] = []
  const timeouts: number[] = []
  const lines: string[] = []
  let cell = 0
  let wake = () => {}

  on('settings.read', () => ({ value: { sandbox: { ...sandbox } } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.open', (_, e) => {
    opened.push(e.sandbox ? 'in sandbox' : 'free')
    lines.push(JSON.stringify({ type: 'ready' }))
    return { value: {} }
  })
  on('process.close', () => ({ value: undefined }))
  on('process.send', (_, e) => {
    const message = JSON.parse('text' in e ? String(e.text) : '')

    if (message.type === 'exec') {
      cell = message.id
      timeouts.push(message.timeout)
      lines.push(JSON.stringify({ type: 'call', id: cell, tool, input }))
    } else {
      const stopped = message.type === 'interrupt' ? 'interrupted' : undefined
      const output = message.error ?? message.text ?? 'Stopped.'

      lines.push(
        JSON.stringify({ type: 'done', id: cell, ok: !stopped, output, stopped }),
      )
    }
    wake()
    return { value: undefined }
  })
  on('process.read', async () => {
    while (lines.length === 0) await new Promise<void>(done => (wake = done))
    return { value: { stream: 'stdout', text: `${lines.shift()}\n` } }
  })

  return { sandbox, opened, timeouts }
}

export const runCell = ($: Engine, input: { timeout?: number; background?: boolean } = {}) =>
  $.tool.run({ tool: TOOL, tool_use_id: 't1', code: 'x', ...input })
