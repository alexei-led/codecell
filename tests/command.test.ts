import { type Engine, expect, mock, test } from 'claude-code/testing'
import { emptyTally, runTool, waitedMs } from '../hooks/bridge'
import { suggestions } from '../hooks/command'
import { problemWith, type Values } from '../hooks/options'
import { parseProbe, rowsOf } from '../hooks/versions'
import { fakeKernel, runCell, until } from './fake-kernel'

const ask = (line: string) => {
  const token = /\S+$/.exec(line)?.[0] ?? ''

  return suggestions({ text: line, start: line.length - token.length, token }, [
    'job1',
  ]).map(({ text }) => text)
}

test('the typeahead offers the words, options and values after the command', () => {
  const cases: [string, string[]][] = [
    ['/codecell ru', ['runtimes']],
    ['/code-cell stop', ['stop cell', 'stop job1']],
    // A value comes next, so the row leaves room for it.
    ['/codecell set t', ['timeout ']],
    ['/codecell set steer h', ['hint']],
    ['/codecell set use b', ['balanced']],
    ['/codecell get b', ['backgroundTimeout', 'bun']],
    ['/model s', []],
    ['set s', []],
  ]

  for (const [line, rows] of cases) expect(ask(line)).toEqual(rows)
})

test('waits for tools that overlap count once, as the time limit leaves them out', async () => {
  const answers: (() => void)[] = []
  const $ = {
    agent: { call: () => new Promise(done => answers.push(() => done({}))) },
  } as unknown as Parameters<typeof runTool>[0]
  const tally = emptyTally()
  const call = () =>
    runTool(
      $,
      { tool: 'Read', input: {} } as never,
      { tally },
      new AbortController().signal,
    )

  const [first, second] = [call(), call()]
  const { since } = tally

  answers[0]!()
  await first
  // The second still waits, so the one spell goes on.
  expect([tally.pending, tally.since, tally.waitedMs]).toEqual([1, since, 0])
  expect(waitedMs(tally, since + 3000)).toBe(3000)
  answers[1]!()
  await second
  expect(tally.pending).toBe(0)
  expect(waitedMs(tally, since + 9000)).toBe(tally.waitedMs)
})

test('a value that the limits or the kind rule out is refused', () => {
  const values: Values = {
    timeout: 120,
    maxTimeout: 600,
    backgroundTimeout: 3600,
    use: 'balanced',
    steer: 'auto',
    python: '',
    bun: 'bun',
  }

  expect(problemWith('timeout', 601, values)).toMatch(/at most maxTimeout/)
  expect(problemWith('maxTimeout', 1141, values)).toMatch(/at most 1140/)
  expect(problemWith('maxTimeout', 60, values)).toMatch(/at least timeout/)
  expect(problemWith('timeout', Number.NaN, values)).toMatch(/whole number/)
  expect(problemWith('steer', 'no', values)).toMatch(/auto, deny, hint, off/)
  expect(problemWith('use', 'max', values)).toBeUndefined()
  expect(problemWith('timeout', 600, values)).toBeUndefined()
})

test('what the check did not find shows with what to do about it', () => {
  const found = parseProbe('uv uv 0.14.0 (Homebrew)\npython3 Python 3.15.2\n')
  const rows = rowsOf(
    {
      isChecked: true,
      uv: found.uv,
      bun: found.bun ?? null,
      python: { version: found.python3, from: 'python3 on PATH' },
    },
    '/project',
  )

  expect(rows.map(({ state, version }) => `${state} ${version}`)).toEqual([
    // uv can choose another Python than the one on PATH.
    'unknown 3.15.2',
    'bad ',
    'ok 0.14.0',
    'unknown ',
  ])
  expect(rows[1]?.fix).toMatch(/brew install/)
})

// `/config` beneath the mod: its rows, and what the mod writes to them.
function fakeConfig(on: Parameters<typeof fakeKernel>[0]) {
  const written: [string, unknown][] = []

  on('config.list', () => ({
    value: ['timeout', 'python', 'bun'].map(name => ({
      key: `codecell.${name}`,
      label: name,
      kind: 'text' as const,
      value: '',
      isLocked: false,
      provider: { plugin: 'codecell', tier: 'user' as const },
    })),
  }))
  on('config.set', (_, e) => {
    written.push([e.key, e.value])
    return { value: e.value }
  })
  on('fs.read', () => ({ deny: 'no manifest' }))
  return written
}

const command = ($: Engine, args: string, kind: 'composer' | 'bridge' = 'composer') =>
  $.command.run({
    command: 'codecell',
    args,
    origin: { kind },
    presentation: { isFullscreen: false, columns: 100 },
  })

test('a program to run is not taken from a phone or a relay', async ($, on) => {
  const written = fakeConfig(on)

  fakeKernel(on, 'Bash', { command: 'x' })
  mock.session(on)

  const { text } = await command($, 'set python /opt/python', 'bridge')

  expect(text).toMatch(/at this session's prompt/)
  expect(written).toEqual([])
})

for (const [answer, held, args, writes] of [
  // Nothing to lose: no question.
  ['none', false, 'set timeout 300', [['codecell.timeout', 300]]],
  ['Save', true, 'set timeout 300', [['codecell.timeout', 300]]],
  ['Keep', true, 'set timeout 300', []],
  // A subagent's interpreter ends with the reload too.
  ['Keep', 'by a subagent', 'set timeout 300', []],
  // A program to run is confirmed, also when nothing is held.
  ['Keep', false, 'set python /opt/python', []],
  ['nobody', false, 'set python /opt/python', []],
  ['Save', false, 'set python /opt/python', [['codecell.python', '/opt/python']]],
] as const)
  test(`${args} with ${held ? 'variables held' : 'nothing held'}, answered ${answer}, writes ${writes.length} rows`, async ($, on) => {
    const written = fakeConfig(on)
    const questions: string[] = []

    fakeKernel(on, 'Bash', { command: 'x' })
    on('ui.status', () => ({ value: undefined }))
    on('agent.call', () => ({ value: { result: '', text: '' } }))
    // `$.ui.ask` is a call of this tool.
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      const question = e.questions[0]?.question ?? ''

      questions.push(question)
      return answer === 'nobody'
        ? { deny: 'no one to ask' }
        : { result: { questions: e.questions, answers: { [question]: answer } } }
    })
    mock.session(on)
    if (held) await runCell($, held === true ? {} : { agentId: 'a1' })

    const { text } = await command($, args)

    expect(written).toEqual(writes.map(row => [...row]))
    expect(questions.length).toBe(answer === 'none' ? 0 : 1)
    expect(text).toMatch(writes.length > 0 ? /✓ Saved/ : /Not saved/)
  })

const REPORT = {
  code: { calls: 40, ok: 38, outputChars: 900, totalMs: 1500, big: 1 },
  bash: { calls: 10, ok: 10, outputChars: 2000, totalMs: 900, big: 3 },
  ops: 120,
  returned: 500_000,
  printed: 40_000,
  kept: 460_000,
  days: [['2026-12-29', 40, 460_000]],
  errors: [['NameError', 2]],
  tools: [['Bash', 100, 400_000]],
  parallelSavedMs: 4200,
  waitMs: 100,
  innerFailed: 1,
  denied: 2,
  timeouts: 0,
  hints: 1,
}

test('the Stats tab draws each view of the report, and the command prints it', async ($, on) => {
  const asked: string[][] = []

  fakeConfig(on)
  fakeKernel(on, 'Bash', { command: 'x' })
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    asked.push([...e.argv])
    return {
      value: {
        exitCode: 0,
        stdout: e.argv.includes('--json') ? JSON.stringify(REPORT) : 'Last 3 days',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  mock.session(on)

  expect((await command($, 'stats 3')).text).toBe('Last 3 days')
  expect(asked.at(-1)?.slice(-4)).toEqual(['--days', '3', '--by', 'project'])

  const pane = await $.ui.mount({
    plugin: 'codecell',
    component: 'Pane',
    requestId: 'codecell',
    surface: 'terminal',
    props: {
      title: 'Code',
      isFocused: true,
      bodyColumns: 64,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })
  const shown = async () => JSON.stringify(await pane.drawn())

  await pane.press({ key: 'tab-stats' })
  await until(() => asked.at(-1)?.includes('--json') === true)
  expect(await shown()).toMatch(/chars not printed/)
  expect(await shown()).toMatch(/460k/)
  await pane.press({ key: 'stats-errors' })
  expect(await shown()).toMatch(/NameError/)
  await pane.press({ key: 'stats-savings' })
  expect(await shown()).toMatch(/TOOLS CALLED FROM CODE/)
  await pane.press({ key: 'stats-period' })
  await until(() => asked.at(-1)?.includes('3650') === true)
  expect(asked.at(-1)).toContain('3650')
  await pane.unmount()
})

test('the Settings tab saves what ‹ and › changed, and Runtimes says what is missing', async ($, on) => {
  const written = fakeConfig(on)

  fakeKernel(on, 'Bash', { command: 'x' })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.version', () => ({ value: { version: '2.1.358' } }))
  on('process.run', () => ({
    value: {
      exitCode: 0,
      stdout: 'uv uv 0.14.0\npython3 Python 3.15.2\n',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  mock.session(on)
  // Runs the check, as opening the pane does.
  await command($, 'runtimes')

  const pane = await $.ui.mount({
    plugin: 'codecell',
    component: 'Pane',
    requestId: 'codecell',
    surface: 'terminal',
    props: {
      title: 'Code',
      isFocused: true,
      bodyColumns: 64,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })

  await pane.press({ key: 'tab-runtimes' })
  expect(JSON.stringify(await pane.drawn())).toMatch(/not found/)
  await pane.press({ key: 'tab-settings' })
  await pane.press({ key: 'inc-timeout' })
  expect(written).toEqual([])
  await pane.press({ key: 'save' })
  expect(written).toEqual([['codecell.timeout', 150]])
  await pane.unmount()
})
