import { expect, mock, test } from 'claude-code/testing'
import { foldOf } from '../hooks/card'
import { activityOf } from '../hooks/live'
import { titleOf } from '../hooks/text'
import type { View } from '../types'
import { fakeKernel, runCell, sleep } from './fake-kernel'

const PANE = {
  plugin: 'codecell',
  component: 'Pane',
  requestId: 'codecell',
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

const BAND = {
  plugin: 'codecell',
  component: 'AbovePrompt',
  requestId: 'codecell',
  surface: 'terminal',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

test('the row by the prompt shows long calls and jobs, and nothing else', () => {
  const quiet: View = {
    now: 4_000_000,
    isSandboxed: false,
    jobs: [],
    idle: ['python'],
    recent: [],
  }
  const cell = (age: number, calls = 0) => ({
    cell: {
      id: 't1',
      title: 'x',
      language: 'ts' as const,
      calls,
      startedAt: quiet.now - age,
    },
  })
  const job = { id: 'job1', language: 'python' as const, title: 'x' }
  const jobs = [
    { ...job, startedAt: quiet.now - 3_665_000 },
    { ...job, startedAt: quiet.now },
  ]
  const cases: [Partial<View>, string | undefined][] = [
    [{}, undefined],
    [cell(2_000), undefined],
    [cell(42_000, 7), 'ts 00:42 · 7 calls'],
    [{ ...cell(42_000), jobs }, 'ts 00:42  2 jobs 1:01:05'],
  ]

  for (const [change, line] of cases)
    expect(activityOf({ ...quiet, ...change })).toBe(line)
})

test('a card shows the start while it runs, the failing line after a failure, else no code', () => {
  const failed = 'File "<cell 3>", line 9, in <module>'
  const cases: [number, boolean, string, { from: number; count: number }][] = [
    [20, true, '', { from: 0, count: 8 }],
    [20, false, 'fine', { from: 0, count: 0 }],
    [20, false, failed, { from: 7, count: 3 }],
    // A fold that hides one line costs the row it saves.
    [9, true, '', { from: 0, count: 9 }],
    [3, false, 'fine', { from: 0, count: 3 }],
  ]

  for (const [lines, isRunning, output, shown] of cases)
    expect(foldOf(lines, { isRunning, output })).toEqual(shown)
})

test('the model’s title names a call, else its first line that does something', () => {
  const cases: [string | undefined, string, string][] = [
    ['Count errors', 'import re', 'Count errors'],
    [undefined, 'import re\n\n# count\nprint(1)', 'print(1)'],
    ['  ', 'import re', 'import re'],
    // A drawing with a control character is refused, and with it the stop buttons.
    ['a\u001b[2K\n\u009bb \u202ec', '', 'a[2K b c'],
  ]

  for (const [title, code, shown] of cases) expect(titleOf(title, code)).toBe(shown)
})

test('a refused inner call shows by the prompt, and its code in the pane', async ($, on) => {
  fakeKernel(on, 'Bash', { command: '\u001b[2Krm -r build' })
  // The engine: the model's call is made again as the agent's, which runs it.
  on('agent.call', async (_, e) =>
    e.tool === 'Code'
      ? { value: await $.tool.run({ tool: 'Code', tool_use_id: 't1', code: 'x' }) }
      : { value: { deny: 'no' } },
  )
  mock.session(on)
  mock.clock(on)

  await $.tool.call({
    tool: 'Code',
    tool_use_id: 't1',
    title: 'Clean the build',
    code: 'bash("rm -r build")',
  })

  const band = await $.ui.mount(BAND)

  expect(JSON.stringify(await band.drawn())).toMatch(/refused: Bash \[2Krm/)

  const pane = await $.ui.mount(PANE)

  await pane.press({ key: 'problem' })
  expect(JSON.stringify(await pane.drawn())).toMatch(/Clean the build.*rm -r build/)

  await band.press({ key: 'dismiss' })
  expect(JSON.stringify(await band.drawn())).not.toMatch(/refused/)
  await pane.unmount()
  await band.unmount()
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
