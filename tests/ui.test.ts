import { expect, mock, test } from 'claude-code/testing'
import { statusOf } from '../hooks/live'
import type { View } from '../types'
import { fakeKernel, runCell, sleep } from './fake-kernel'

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
    now: 4_000_000,
    isSandboxed: true,
    jobs: [],
    idle: ['python'],
    session: { code: 9, bash: 1, keptChars: 1, failed: 1, refused: 0, waitMs: 1 },
    recent: [],
  }
  const cell = (age: number) => ({
    cell: { id: 't1', language: 'ts' as const, calls: 0, startedAt: quiet.now - age },
  })
  const job = { id: 'job1', language: 'python' as const, title: 'x' }
  const jobs = [
    { ...job, startedAt: quiet.now - 3_665_000 },
    { ...job, startedAt: quiet.now },
  ]
  const cases: [Partial<View>, string | undefined, string | undefined][] = [
    [{}, undefined, undefined],
    [cell(2_000), undefined, undefined],
    [cell(42_000), undefined, 'ts 00:42'],
    [{}, 'refused: Bash rm', 'refused: Bash rm'],
    [{ isSandboxed: false, jobs }, undefined, 'no sandbox · 2 jobs 1:01:05'],
  ]

  for (const [change, alert, status] of cases)
    expect(statusOf({ ...quiet, ...change }, alert)).toBe(status)
})

test('a refused inner call shows in the status and in the pane', async ($, on) => {
  const statuses: (string | undefined)[] = []

  fakeKernel(on, 'Bash', { command: 'rm -r build' })
  // The engine: the model's call is made again as the agent's, which runs it.
  on('agent.call', async (_, e) =>
    e.tool === 'Code'
      ? { value: await $.tool.run({ tool: 'Code', tool_use_id: 't1', code: 'x' }) }
      : { value: { deny: 'no' } },
  )
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  mock.session(on)
  mock.clock(on)

  await $.tool.call({ tool: 'Code', tool_use_id: 't1', code: 'x' })
  expect(statuses.at(-1)).toBe('refused: Bash rm')

  const ui = await $.ui.mount(PANE)

  expect(JSON.stringify(await ui.drawn())).toMatch(/1 call · refused: Bash rm/)
  await ui.unmount()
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
  await sleep(20)
  expect(JSON.stringify(session.appended())).toMatch(/job1 ended \(the user stopped it\)/)
  expect(prompts).toEqual([])
  await ui.unmount()
})
