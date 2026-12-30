import { expect, mock, test } from 'claude-code/testing'
import { fitting, foldOf } from '../hooks/card'
import { activityOf } from '../hooks/live'
import { titleOf } from '../hooks/text'
import type { View } from '../types'
import { fakeKernel, runCell, sleep, until } from './fake-kernel'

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
    ['a\u001b[2K\n\u009bb \u202ec', '', 'a b c'],
  ]

  for (const [title, code, shown] of cases) expect(titleOf(title, code)).toBe(shown)
})

// A rule's refusal is a value. A hook's makes the call reject. At an Esc the model's
// call ends while the cell still runs.
for (const [by, refusal, isCut] of [
  ['a rule, before an Esc,', { value: { deny: 'no' } }, true],
  ['a hook', { deny: 'no' }, false],
] as const)
  test(`an inner call that ${by} refused shows by the prompt, and its code in the pane`, async ($, on) => {
    const { process } = fakeKernel(on, 'Bash', { command: '\u001b[2Krm -r build' })
    let isRefused = false

    process.isStuck = isCut
    // The engine: the model's call is made again as the agent's, which runs it.
    on('agent.call', async (_, e) => {
      if (e.tool !== 'Code') {
        isRefused = true
        return refusal
      }

      const ran = $.tool.run({ tool: 'Code', tool_use_id: 't1', code: 'x' })

      if (!isCut) return { value: await ran }
      void ran.catch(() => {})
      await until(() => isRefused)
      await sleep(5)
      return { deny: 'Interrupted.' }
    })
    mock.session(on)

    await $.tool.call({
      tool: 'Code',
      tool_use_id: 't1',
      title: 'Clean the build',
      code: 'bash("rm -r build")',
    })

    const band = await $.ui.mount(BAND)

    expect(JSON.stringify(await band.drawn())).toMatch(/refused: Bash rm/)

    const pane = await $.ui.mount(PANE)

    await pane.press({ key: 'problem' })
    expect(JSON.stringify(await pane.drawn())).toMatch(/Clean the build.*rm -r build/)

    await band.press({ key: 'dismiss' })
    expect(JSON.stringify(await band.drawn())).not.toMatch(/refused/)
    await pane.unmount()
    await band.unmount()
  })

const structuredPatch = [
  {
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    // A drawing with a control character is refused whole.
    lines: ['-old line', '+new line\u001b[2K'],
  },
]

test('a card draws whole changes only, as many as fit', () => {
  const change = (lines: number) => ({ file: 'a.ts', diff: '', lines })
  const [large, small, huge] = [change(30), change(2), change(290)]

  // One that does not fit hides none after it.
  expect(fitting([large, small, huge], false)).toEqual([small])
  expect(fitting([huge, large, small], true)).toEqual([large, small])
})

// The folded code hides both from the user.
const UNSANDBOXED = { command: 'gh pr list', dangerouslyDisableSandbox: true }
const done = { value: { result: { structuredPatch }, text: 'done' } }

for (const [what, tool, input, isSandboxed, reply, line] of [
  [
    'an edit',
    'Edit',
    { file_path: '/project/app/a.ts' },
    true,
    done,
    /app\/a\.ts.*\+new line.*edited a\.ts/,
  ],
  ['a command outside the sandbox', 'Bash', UNSANDBOXED, true, done, /1 command asked/],
  [
    'a refused one',
    'Bash',
    UNSANDBOXED,
    true,
    { value: { deny: 'no' } },
    /1 command asked.*refused: Bash gh/,
  ],
  ['the flag with no sandbox', 'Bash', UNSANDBOXED, false, done, /^(?!.*asked)/],
] as const)
  test(`a card says what its code did: ${what}`, async ($, on) => {
    const { sandbox } = fakeKernel(on, tool, input)

    sandbox.enabled = isSandboxed
    on('agent.call', async (_, e) =>
      e.tool === 'Code'
        ? { value: await $.tool.run({ tool: 'Code', tool_use_id: 't1', code: 'x' }) }
        : reply,
    )
    mock.session(on)
    await $.tool.call({ tool: 'Code', tool_use_id: 't1', code: 'x' })

    const card = await $.ui.mount({
      plugin: 'codecell',
      component: 'ToolUse',
      requestId: 't1',
      surface: 'terminal',
      props: {
        tool: 'Code',
        tool_use_id: 't1',
        input: { code: 'x' },
        output: 'done',
        isRunning: false,
        isErrored: false,
        isInterrupted: false,
      },
    } as never)

    expect(JSON.stringify(await card.drawn())).toMatch(line)
    await card.unmount()
  })

test('a card can open an output of one long line', async $ => {
  const card = await $.ui.mount({
    plugin: 'codecell',
    component: 'ToolUse',
    requestId: 't1',
    surface: 'desktop',
    props: {
      tool: 'Code',
      tool_use_id: 't1',
      // A title of the wrong type must not cost the card.
      input: { code: 'x', title: 5 },
      output: 'y'.repeat(5000),
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
  } as never)

  expect(JSON.stringify(await card.drawn())).not.toMatch(/y{5000}/)
  await card.press({ key: 'output' })
  expect(JSON.stringify(await card.drawn())).toMatch(/y{5000}/)
  await card.unmount()
})

// A resumed conversation is drawn before `session.start`.
for (const [value, shows] of [
  [true, 'show code, 5 lines'],
  [false, 'show less'],
] as const)
  test(`a card drawn before the session starts, verbose ${value}: ${shows}`, async ($, on) => {
    on('config.list', () => ({ value: [{ key: 'verbose', value }] as never }))
    const card = await $.ui.mount({
      plugin: 'codecell',
      component: 'ToolUse',
      requestId: 't1',
      surface: 'terminal',
      viewport: { columns: 55, rows: 40, isFullscreen: true },
      props: {
        tool: 'Code',
        tool_use_id: 't1',
        input: { code: 'a\nb\nc\nd\ne' },
        output: 'done',
        isRunning: false,
        isErrored: false,
        isInterrupted: false,
        isExpanded: true,
      },
    } as never)

    expect(JSON.stringify(await card.drawn())).toMatch(shows)
    await card.unmount()
  })

for (const hangs of [false, true])
  test(`a job stopped from the pane starts no turn, and the model is told${hangs ? ', also when it does not answer' : ''}`, async ($, on) => {
    const prompts: string[] = []
    const { process, clock } = fakeKernel(on, 'Bash', { command: 'slow' })

    process.hangs = hangs
    on('agent.call', () => new Promise(() => {}))
    on('ui.toast', () => ({ value: undefined }))
    on('ui.status', () => ({ value: undefined }))
    on('prompt.submit', (_, e) => {
      prompts.push(e.text)
      return { text: e.text }
    })

    const session = mock.session(on)

    await runCell($, { background: true })

    const ui = await $.ui.mount(PANE)

    await ui.press({ key: 'stop-job1' })
    if (hangs) {
      await sleep(20)
      await clock.advance(7000)
    }
    await until(() => session.appended().length > 0)
    expect(JSON.stringify(session.appended())).toMatch(
      /job1 ended \(the user stopped it\)/,
    )
    expect(prompts).toEqual([])
    await ui.unmount()
  })
