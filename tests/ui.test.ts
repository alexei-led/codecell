import { expect, mock, test } from 'claude-code/testing'
import { brief } from '../hooks/bridge'
import { fitting } from '../hooks/card'
import { activityOf } from '../hooks/live'
import { failureOf, titleOf } from '../hooks/text'
import { TOOL } from '../hooks/tool'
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

const card = (props: Record<string, unknown>, surface = 'terminal') =>
  ({
    plugin: 'codecell',
    component: 'ToolUse',
    requestId: 't1',
    surface,
    props: {
      tool: TOOL,
      tool_use_id: 't1',
      input: { code: 'x' },
      output: 'done',
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      ...props,
    },
  }) as never

test('the row by the prompt shows long calls, jobs and dialogs, and nothing else', () => {
  const quiet: View = {
    now: 4_000_000,
    isSandboxed: false,
    jobs: [],
    idle: ['python'],
    recent: [],
  }
  const cell = (age: number, more: Partial<NonNullable<View['cell']>> = {}) => ({
    cell: {
      id: 't1',
      title: 'x',
      language: 'ts' as const,
      calls: 7,
      startedAt: quiet.now - age,
      codeMs: age,
      limit: 120,
      ...more,
    },
  })
  const job = { id: 'job1', language: 'python' as const, title: 'x' }
  const jobs = [
    { ...job, startedAt: quiet.now - 3_665_000 },
    { ...job, startedAt: quiet.now },
  ]
  const waits = 'Bash git push'
  const cases: [Partial<View>, string | undefined][] = [
    [{}, undefined],
    [cell(2_000), undefined],
    [cell(42_000, { last: 'Bash make test' }), 'ts 00:42/120s  x · Bash make test'],
    [{ ...cell(42_000), jobs }, 'ts 00:42/120s  x   +2 jobs 1:01:05'],
    [{ ...cell(2_000, { callSince: 1 }), waits }, `ts 00:02  waits for you: ${waits}`],
    // A dialog that no call of ours waits on says nothing here.
    [{ ...cell(2_000), waits }, undefined],
    [{ jobs: jobs.slice(1), waits }, `job1 00:00  waits for you: ${waits}`],
  ]

  for (const [change, line] of cases)
    expect(activityOf({ ...quiet, ...change })).toBe(line)
})

test('a failure says its error first, and loses nothing it does not recognise', () => {
  const python = [
    'Traceback (most recent call last):',
    '  File "<cell 3>", line 2, in <module>',
    '    boom()',
    'ValueError: no such',
    'second line',
    '(What ran before the error stays. Fix it and run only the rest.)',
  ].join('\n')
  const ts = [
    'error: Edit: String to replace not found',
    '    [cell 1] in run: await tool("Edit", {})',
  ].join('\n')
  const stopped = 'Stopped: time limit of 2 s. Variables are kept.'

  expect(failureOf(python, 'python', 'x = 1\nboom()')).toMatchObject({
    error: 'ValueError: no such',
    tail: 'second line',
    line: 2,
    source: 'boom()',
    isTrace: true,
  })
  expect(failureOf(ts, 'ts', 'const a = 1\nawait tool("Edit", {})')).toMatchObject({
    error: 'error: Edit: String to replace not found',
    line: 2,
    isTrace: true,
  })
  expect(failureOf(`a\n${stopped}`, 'python', '').error).toBe(stopped)
  expect(failureOf('one\ntwo', 'python', '')).toMatchObject({
    lines: ['one', 'two'],
    error: undefined,
  })
})

test('the model’s title names a call, else its first line that does something', () => {
  const cases: [string | undefined, string, string][] = [
    ['Count errors', 'import re', 'Count errors'],
    [undefined, 'import re\n\n# count\nprint(1)', 'print(1)'],
    ['  ', 'import re', 'import re'],
    // A drawing with a control character is refused, and with it the stop buttons.
    ['a\u001b[2K\n\u009bb \u202ec', '', 'a b c'],
    ['t'.repeat(61), '', `${'t'.repeat(59)}…`],
  ]

  for (const [title, code, shown] of cases) expect(titleOf(title, code)).toBe(shown)
  // A command goes to the screen and to the model: one clean line, cut.
  expect(brief('Bash', { command: 'git  log\n\u001b[2K--oneline' })).toBe(
    'Bash git log --oneline',
  )
  expect(brief('Bash', { command: 'x'.repeat(99) })).toBe(`Bash ${'x'.repeat(54)}…`)
})

// A rule's refusal is a value. A hook's makes the call reject.
for (const [by, refusal] of [
  ['a rule', { value: { deny: 'no' } }],
  ['a hook', { deny: 'no' }],
] as const)
  test(`an inner call that ${by} refused shows by the prompt, and its code in the pane`, async ($, on) => {
    const { sandbox } = fakeKernel(on, 'Bash', { command: '\u001b[2Krm -r build' })

    sandbox.enabled = false
    on('agent.call', () => refusal)
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('command.register', () => ({ value: { command: 'codecell' } }))
    mock.session(on)
    // Reads the sandbox settings.
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    await $.tool.call({
      tool: TOOL,
      tool_use_id: 't1',
      title: 'Clean the build',
      code: 'bash("rm -r build")',
    })

    const band = await $.ui.mount(BAND)
    const pane = await $.ui.mount(PANE)

    expect(JSON.stringify(await band.drawn())).toMatch(/refused: Bash rm -r build/)
    // The warning about the sandbox stays in sight in a narrow pane.
    expect(JSON.stringify(await pane.drawn())).toMatch(/sandbox off.*⚠.*refused: Bash/)

    await band.press({ key: 'line' })
    expect(JSON.stringify(await pane.drawn())).toMatch(/Clean the build.*rm -r build/)
    await pane.press({ key: 'back' })
    expect(JSON.stringify(await pane.drawn())).toMatch(/"call-t1"/)

    await band.press({ key: 'dismiss' })
    expect(JSON.stringify(await band.drawn())).not.toMatch(/refused/)
    await pane.unmount()
    await band.unmount()
  })

// Claude Code says apart that a dialog is open, and what the one on screen asks.
test('code waits for the user only while a dialog of its call is open', async ($, on) => {
  fakeKernel(on, 'Bash', { command: 'git push' })
  on('agent.call', () => new Promise(() => {}))
  on('session.state', (_, e) => ({ status: e.status }))
  on('ui.render', () => ({ type: 'Box', props: {}, children: [] }) as never)
  mock.session(on)
  await runCell($, { background: true })

  const band = await $.ui.mount(BAND)
  const shown = async () => JSON.stringify(await band.drawn())
  const prompt = { status: 'waiting', waitingFor: 'permission prompt' } as const
  let dialogs = 0
  const ask = (plugin: string) =>
    $.ui.mount({
      plugin: 'codecell',
      component: 'Ask',
      requestId: `d${dialogs++}`,
      surface: 'terminal',
      props: { plugin, tool: 'Bash', input: { command: 'git push' } },
    } as never)

  await $.session.state(prompt)
  expect(await shown()).not.toMatch(/waits for you/)
  await ask('codecell')
  await $.session.state(prompt)
  expect(await shown()).toMatch(/waits for you: Bash git push/)
  // The dialog of another's call.
  await ask('other')
  await $.session.state(prompt)
  expect(await shown()).not.toMatch(/waits for you/)
  await ask('codecell')
  await $.session.state({ status: 'busy' })
  expect(await shown()).not.toMatch(/waits for you/)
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

test('a card draws its diffs whole: folded all or none, open as many as fit', () => {
  const change = (lines: number) => ({ file: 'a.ts', diff: '', lines })
  const [small, large, huge] = [change(2), change(30), change(290)]

  expect(fitting([small, small], false)).toEqual([small, small])
  expect(fitting([large, small], false)).toEqual([])
  // One that does not fit hides none after it.
  expect(fitting([huge, large, small], true)).toEqual([large, small])
})

// The folded code hides both from the user.
const UNSANDBOXED = { command: 'gh pr list', dangerouslyDisableSandbox: true }
const done = { value: { result: { structuredPatch }, text: 'done' } }
const created = { value: { result: { structuredPatch: [] }, text: 'done' } }
const failed = {
  value: { result: undefined, text: 'exit code 1', isError: true as const },
}

for (const [what, tool, input, isSandboxed, reply, line] of [
  [
    'an edit',
    'Edit',
    { file_path: '/project/app/a.ts' },
    true,
    done,
    /"M".*app\/a\.ts.*" \+","1".*" -","1".*\+new line/,
  ],
  [
    'a new file',
    'Write',
    { file_path: '/project/new.ts' },
    true,
    created,
    /"A".*new\.ts/,
  ],
  // A command with `check=False` that fails is normal work.
  [
    'a command that failed',
    'Bash',
    { command: 'x' },
    true,
    failed,
    /✓.*1 of 1 call failed/,
  ],
  ['a command outside the sandbox', 'Bash', UNSANDBOXED, true, done, /1 command asked/],
  [
    'a refused one',
    'Bash',
    UNSANDBOXED,
    true,
    { value: { deny: 'no' } },
    /⚠.*refused: Bash gh pr list.*1 command asked/,
  ],
  ['the flag with no sandbox', 'Bash', UNSANDBOXED, false, done, /^(?!.*asked)/],
] as const)
  test(`a card says what its code did: ${what}`, async ($, on) => {
    const { sandbox } = fakeKernel(on, tool, input)

    sandbox.enabled = isSandboxed
    on('agent.call', () => reply)
    mock.session(on)
    await $.tool.call({ tool: TOOL, tool_use_id: 't1', code: 'x' })

    const drawn = await $.ui.mount(card({}))

    expect(JSON.stringify(await drawn.drawn())).toMatch(line)
    await drawn.unmount()
  })

test('a card can open an output of one long line', async $ => {
  const drawn = await $.ui.mount(
    // A title of the wrong type must not cost the card.
    card({ input: { code: 'x', title: 5 }, output: 'y'.repeat(5000) }, 'desktop'),
  )

  expect(JSON.stringify(await drawn.drawn())).not.toMatch(/y{501}/)
  await drawn.press({ key: 'more' })
  expect(JSON.stringify(await drawn.drawn())).toMatch(/y{5000}/)
  await drawn.unmount()
})

// A resumed conversation is drawn before `session.start`.
for (const [value, shows] of [
  [true, '▸ 5 lines of code'],
  [false, '▾ show less'],
] as const)
  test(`a card drawn before the session starts, verbose ${value}: ${shows}`, async ($, on) => {
    on('config.list', () => ({ value: [{ key: 'verbose', value }] as never }))
    const drawn = await $.ui.mount({
      ...(card({ input: { code: 'a\nb\nc\nd\ne' }, isExpanded: true }) as object),
      viewport: { columns: 55, rows: 40, isFullscreen: true },
    } as never)

    expect(JSON.stringify(await drawn.drawn())).toMatch(shows)
    await drawn.unmount()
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
