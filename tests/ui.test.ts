import { expect, mock, test } from 'claude-code/testing'
import { statusOf } from '../hooks/live'
import type { View } from '../types'
import { fakeKernel, runCell } from './fake-kernel'

const PANE = {
  plugin: 'code-tool',
  component: 'Pane',
  requestId: 'code-tool',
  surface: 'terminal',
  props: {
    title: 'Code',
    isFocused: true,
    bodyColumns: 52,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

test('the status entry says nothing until there is something to act on', () => {
  const quiet: View = {
    now: 100_000,
    isSandboxed: true,
    jobs: [],
    idle: ['python'],
    session: { code: 9, bash: 1, keptChars: 1, failed: 1, refused: 0, waitMs: 1 },
    recent: [],
  }
  const cell = { id: 't1', language: 'ts' as const, calls: 0 }
  const job = { id: 'job1', language: 'python' as const, title: 'x' }

  expect(statusOf(quiet)).toBe(undefined)
  expect(statusOf({ ...quiet, cell: { ...cell, startedAt: 98_000 } })).toBe(undefined)
  expect(statusOf({ ...quiet, cell: { ...cell, startedAt: 58_000 } })).toBe('ts 00:42')
  expect(statusOf(quiet, 'refused: Bash rm')).toBe('refused: Bash rm')
  expect(
    statusOf({
      ...quiet,
      isSandboxed: false,
      jobs: [
        { ...job, startedAt: 35_000 },
        { ...job, startedAt: 90_000 },
      ],
    }),
  ).toBe('no sandbox · 2 jobs 01:05')
})

test('a job stopped from the pane starts no turn, and the model is told', async ($, on) => {
  const prompts: string[] = []

  fakeKernel(on, 'Bash', { command: 'slow' })
  on('agent.call', () => new Promise(() => {}))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })

  const session = mock.session(on)

  mock.clock(on)

  await runCell($, { background: true })

  const ui = await $.ui.mount(PANE)

  await ui.press({ key: 'stop-job1' })
  expect(JSON.stringify(session.appended())).toMatch(/job1 ended \(the user stopped it\)/)
  expect(prompts).toEqual([])
  await ui.unmount()
})
