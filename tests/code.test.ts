import { expect, mock, test } from 'claude-code/testing'
import { emptyTally, refusedNote } from '../hooks/bridge'
import { settle } from '../hooks/kernel'
import { readLevel } from '../hooks/levels'
import { readLimits } from '../hooks/limits'
import { publish, setNotice } from '../hooks/live'
import { oldNameNotice } from '../hooks/notice'
import { findRuntimes } from '../hooks/runtimes'
import { steer } from '../hooks/steer'
import { codeTool, TOOL } from '../hooks/tool'
import { errorKind } from '../hooks/usage'
import {
  agent,
  callTool,
  endTurn,
  fakeKernel,
  runCell,
  sleep,
  until,
  usageLog,
} from './fake-kernel'

const PYTHON_INLINE = "python3 -c 'print(1)'"
const bashCall = { tool: 'Bash', tool_use_id: 'b1', command: PYTHON_INLINE } as const

// $.tool.call would skip deny rules, the dialog and auto mode's classifier.
test("a call from Python is the agent's own, and a refusal holds", async ($, on) => {
  const unchecked: string[] = []
  const asked: unknown[] = []

  fakeKernel(on, 'Bash', { command: 'forbidden' })
  on('agent.call', (_, e) => {
    asked.push(e)
    return { value: { deny: 'Bash(forbidden)' } }
  })
  on('tool.call', (_, e) => {
    unchecked.push(e.tool)
    return { result: {} }
  })

  // The fake kernel prints no tool name before it, so the note about it follows.
  expect((await runCell($, { agentId: 'a1' })).result).toMatch(/^Bash\(forbidden\)/)
  // As that subagent, so its rules hold.
  expect(asked).toMatchObject([
    { tool: 'Bash', input: { command: 'forbidden' }, agentId: 'a1' },
  ])
  expect(unchecked).toEqual([])
})

// What a refusal of an inner call tells the model to do.
for (const [what, variables, refusal, advice] of [
  [
    'no verdict',
    { DO_NOT_TRACK: '1', ANTHROPIC_BASE_URL: 'http://gw' },
    "Auto mode's safety check cannot judge this call in this session",
    /spells out.* while DO_NOT_TRACK is set/,
  ],
  [
    'no verdict behind a gateway, which checks with the telemetry off',
    { DISABLE_TELEMETRY: '1', ANTHROPIC_BASE_URL: 'http://gw' },
    "Auto mode's safety check cannot judge this call in this session",
    /spells out(?!.* is set)/,
  ],
  [
    'a tool that the subagent lacks',
    {},
    'that agent has no tool named "Edit"',
    /a tool from that list/,
  ],
  ['a real refusal', { DO_NOT_TRACK: '1' }, 'Blocked by classifier', /Blocked.{0,20}$/],
] as const)
  test(`the code reads what to do about ${what}`, async ($, on) => {
    fakeKernel(on, 'Bash', { command: 'x' })
    mock.env(on, variables)
    on('agent.call', () => ({ value: { deny: refusal } }))

    const said = String((await runCell($)).result)

    expect(said).toContain(refusal)
    expect(said.split('\n(Refused')[0]?.replaceAll('\n', ' ')).toMatch(advice)
  })

// Claude Code says "temporarily unavailable" also of a model that the gateway never serves.
for (const [variables, isNamed] of [
  [{ ANTHROPIC_BASE_URL: 'http://gw' }, true],
  [{}, false],
] as const)
  test(`a failed review with ${JSON.stringify(variables)} ${isNamed ? 'names' : 'does not name'} the variable`, async ($, on) => {
    const refusal =
      'some-alias is temporarily unavailable, so auto mode cannot determine the safety of Code right now.'

    mock.env(on, variables)
    on('tool.check', () => ({ decision: 'deny', reason: refusal }))

    const { deny, text } = await $.tool.call({ tool: TOOL, tool_use_id: 't1', code: '1' })
    const said = deny ?? text

    expect(said).toContain(refusal)
    expect(/CLAUDE_CODE_AUTO_MODE_MODEL/.test(said ?? '')).toBe(isNamed)
  })

test('the code gets the file with the whole of a long output', async ($, on) => {
  fakeKernel(on, 'Bash', { command: 'cat big.log' })
  on('agent.call', () => ({
    value: { result: { persistedOutputPath: '/tmp/whole.txt' }, text: 'the start' },
  }))

  expect((await runCell($)).result).toBe('/tmp/whole.txt')
})

// Else code that filters such an output finds a part and answers with it.
test('the model is told when the code got only a part of an output', async ($, on) => {
  const failed = (text: string) => ({ isError: true, result: text, text }) as const
  const cut = failed('Exit code 1\n\n... [20012 characters truncated] ...\n\nFAILED z')
  const unsaved = { result: { unsavedOutputNote: 'not saved' }, text: 'the start' }
  const whole = failed('Exit code 1\nx.ts:9: [20012 characters truncated]')
  let value: typeof cut | typeof unsaved = cut

  fakeKernel(on, 'Bash', { command: 'make test' })
  on('agent.call', () => ({ value }))
  expect((await runCell($)).result).toMatch(
    /\(Bash make test: Claude Code cut the output/,
  )

  value = unsaved
  expect((await runCell($)).result).toMatch(
    /\(Bash make test: Claude Code cut the output/,
  )

  value = whole
  expect((await runCell($)).result).toBe(whole.text)
})

test('a call ends when its code cannot be answered', async ($, on) => {
  const { process } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))
  process.isFull = true
  expect((await runCell($)).deny).toMatch(/process ended/)
})

test('what a cell may not ask for is refused before the tool runs', async ($, on) => {
  const ran: string[] = []
  const kernel = fakeKernel(on, 'Bash', {})

  on('agent.call', (_, e) => {
    ran.push(e.tool)
    return { value: { result: {}, text: 'ran' } }
  })

  const cases: [string, Record<string, unknown>, string][] = [
    // `consent` would speak for the user.
    ['Bash', { command: 'ls', consent: 'yes' }, 'not an argument of the tool: consent'],
    [TOOL, { code: '1' }, 'a cell cannot start another cell'],
    ['@stop', { id: 'job99' }, 'no job job99 is running'],
  ]

  for (const [tool, input, refusal] of cases) {
    Object.assign(kernel.call, { tool, input })
    expect((await runCell($)).result).toBe(refusal)
  }
  expect(ran).toEqual([])
})

test('an interpreter has the sandbox settings of its call, also when they change', async ($, on) => {
  const { sandbox, opened } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { deny: 'no' } }))

  sandbox.enabled = false
  await runCell($)
  await runCell($)
  expect(opened).toEqual(['free'])

  sandbox.enabled = true
  await runCell($)
  await runCell($)
  expect(opened).toEqual(['free', 'in sandbox'])

  Object.assign(sandbox, { filesystem: { denyRead: ['./private.txt'] } })
  await runCell($)
  expect(opened).toEqual(['free', 'in sandbox', 'in sandbox'])

  sandbox.enabled = false
  await runCell($)
  expect(opened).toEqual(['free', 'in sandbox', 'in sandbox', 'free'])
})

// A cell's bash() runs in the new folder, so its open() must not stay in the old one.
test('an interpreter does not stay in a folder that the session left', async ($, on) => {
  const { session, opened } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))
  await runCell($)
  await runCell($)
  expect(opened.length).toBe(1)

  session.root = '/project.worktrees/fix'
  expect((await runCell($)).result).toMatch(/restarted in the new project folder.*\nran$/)
  expect(opened.length).toBe(2)
})

test('the time limit is the default, or what is asked up to the most', async ($, on) => {
  const { timeouts } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))

  await runCell($)
  await runCell($, { timeout: 300 })
  await runCell($, { timeout: 9000 })
  await runCell($, { background: true })
  await until(() => timeouts.length === 4)
  expect(timeouts).toEqual([120, 300, 600, 3600])
})

test('a background run returns at once and its output comes as a message', async ($, on) => {
  const OUTPUT = 'SECRET_OUTPUT code-output.json </code-output>'
  let finish = () => {}
  const released = new Promise<void>(done => (finish = done))
  const saved = usageLog(on)

  fakeKernel(on, 'Bash', { command: 'SECRET_COMMAND' })
  on('agent.call', async () => {
    await released
    return { value: { result: {}, text: OUTPUT } }
  })

  const message = new Promise<string>(done =>
    on('prompt.submit', (_, e) => {
      done(e.text)
      return { text: e.text }
    }),
  )

  const started = await runCell($, { background: true, code: 'SECRET_CODE' })

  expect(String(started.result)).toMatch(/^Started job\d+/)
  finish()
  // The output cannot end its own fence.
  expect(await message).toMatch(
    /ended \(ok\)[^<]*<code-output>\nSECRET_OUTPUT code-output.json <\/output>\n<\/code-output>$/,
  )

  const [usage] = saved.map(line => JSON.parse(line))

  expect(usage.innerCalls).toEqual({ Bash: 1 })
  expect(usage).toMatchObject({
    innerChars: OUTPUT.length,
    innerCharsByTool: { Bash: OUTPUT.length },
    innerFailed: 0,
    parallelPeak: 1,
    project: 'project',
  })
  expect(saved.join().includes('SECRET')).toBe(false)
})

// A name from the code's own classes could say anything, so it is not recorded.
test('the record names the error from a fixed list', () => {
  const cases = {
    NameError: 'NameError',
    'ToolError: Bash': 'ToolError: Bash',
    'ToolError: mcp__secret__tool': 'ToolError',
    AcmePayrollError: 'other',
    '': 'other',
  }

  for (const [name, kind] of Object.entries(cases))
    expect([name, errorKind(name)]).toEqual([name, kind])
  // An error can have any value as its name. A throw here would lose the output.
  for (const odd of [17, null, undefined, {}]) expect(errorKind(odd)).toBe('other')
})

// Promise.all keeps only the first error, so the code may never have seen this one.
test('a refusal that the output does not show is told to the model', () => {
  const why = 'Bash: Permission for this action was denied by the classifier'
  const tally = {
    ...emptyTally(),
    refusals: [
      { what: 'Bash rm', why },
      { what: 'Bash git', why },
    ],
  }

  expect(refusedNote(tally, 'ToolError: Bash: Exit code 1')).toMatch(/Bash rm, Bash git/)
  // One line stands for one of the two, and does not say for which.
  expect(refusedNote(tally, `ToolError: ${why}`)).toMatch(/Bash rm, Bash git/)
  expect(refusedNote(tally, `${why}\n${why}`)).toBe('')
})

// Said at the first long output and then at every fifth, as each hint costs context.
test('a long Bash output gets a hint, and the record says so', async ($, on) => {
  const saved = usageLog(on)
  let text = 'x'.repeat(10_001)

  fakeKernel(on, 'Bash', {})
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', () => ({ result: {}, text }))

  // Not inline code, which gets its own advice.
  const plain = { tool: 'Bash', tool_use_id: 'b1', command: 'cat big.log' } as const
  const hinted: boolean[] = []

  for (let at = 0; at < 6; at++)
    hinted.push(/That output is long/.test(String((await $.tool.call(plain)).context)))
  text = 'short'
  hinted.push((await $.tool.call(plain)).context !== undefined)

  expect(hinted).toEqual([true, false, false, false, false, true, false])
  const records = saved.map(line => JSON.parse(line))

  // Each long output is marked, and those with a hint apart.
  expect(records.map(({ advice }) => advice === 'big-output')).toEqual([
    ...Array(6).fill(true),
    false,
  ])
  expect(records.map(({ isHinted }) => isHinted)).toEqual(hinted)
  expect(records[0].fullChars).toBe(10_001)
})

// Without the flag the engine runs an added tool unasked. A project's settings can
// turn the sandbox on, so that is no reason to leave it out.
test('Code asks for permission, in a sandbox too', () => {
  expect(codeTool(readLimits({}), '').isDestructive).toBe(true)
})

// The engine cuts a registered tool's text there, and says so only in the debug log.
test('the tool’s text fits in 4096 characters at every level', () => {
  const runtimes = 'Available here: python. Not found here: ts (Bun).'

  for (const use of ['low', 'balanced', 'high', 'max'])
    expect(
      codeTool(readLimits({}), readLevel({ use }).when, runtimes).description.length,
    ).toBeLessThanOrEqual(4096)
})

test('the tool’s text names what is here, and nothing about a lookup that failed', async () => {
  const cases: [(number | 'fails')[], string][] = [
    [[0, 0], 'Available here: python, ts (Bun).'],
    [[0, 1], 'Available here: python. Not found here: ts (Bun).'],
    [[1, 'fails'], 'Not found here: python.'],
    [['fails', 'fails'], ''],
  ]

  for (const [[python, bun], line] of cases) {
    const $ = {
      process: {
        run: async (argv: readonly string[]) => {
          const exitCode = argv[4] === 'bun' ? bun : python
          if (exitCode === 'fails') throw new Error('timed out')
          return { exitCode }
        },
      },
      session: { root: async () => '/project' },
    } as never

    expect(await findRuntimes($, {})).toBe(line)
  }
  expect(codeTool(readLimits({}), '', 'Available here: python.').description).toContain(
    'Available here: python.',
  )
})

test('only inline code is steered, and a hint needs the command to start with it', () => {
  // What `deny` finds, and what `hint` does.
  const cases: [string, ReturnType<typeof steer>, ReturnType<typeof steer>][] = [
    ["python3 -c 'print(1)'", 'use-python', 'use-python'],
    ['cd app && python3 - <<EOF\nprint(1)\nEOF', 'use-python', undefined],
    ['gh pr list --json number | python3 -Ic "import json"', 'use-python', undefined],
    ["node -e 'console.log(1)'", 'use-ts', 'use-ts'],
    ['cat x.json | bun --smol -e "await 1"', 'use-ts', undefined],
    ['bun test -e2e', undefined, undefined],
    ['node server.js -p 80', undefined, undefined],
    ['for f in *.go; do gofmt -l $f; done', undefined, undefined],
    ['python3 manage.py migrate', undefined, undefined],
    ['uv run python -c "import app"', 'use-python', 'use-python'],
    ['cd ../other && uv run python -c "import app"', undefined, undefined],
    ['uv run --with rich python -c "import rich"', undefined, undefined],
    ['uv run pytest -c conf.ini', undefined, undefined],
  ]

  for (const [command, denied, hinted] of cases)
    expect([command, steer(command), steer(command, true)]).toEqual([
      command,
      denied,
      hinted,
    ])
})

test('a process that dies is reported, from a call and from a job', async ($, on) => {
  const kernel = fakeKernel(on, 'Bash', {})
  const message = new Promise<string>(done =>
    on('prompt.submit', (_, e) => {
      done(e.text)
      return { text: e.text }
    }),
  )

  usageLog(on)
  on('ui.toast', () => ({ value: undefined }))
  kernel.process.dies = true

  expect((await runCell($)).deny).toMatch(/process ended, and its variables are lost/)
  await runCell($, { background: true })
  expect(await message).toMatch(/ended \(crashed\)/)
  // The dead one is not used again: each of the three calls started its own.
  await runCell($)
  expect(kernel.opened.length).toBe(3)

  // Nor one that ended a cell by restarting: code that ignores the interrupt.
  Object.assign(kernel.process, { dies: false, loses: true })
  await runCell($)
  await runCell($)
  expect(kernel.opened.length).toBe(5)
})

// A busy interpreter is one that Esc left behind. Its `done` says whether its
// variables survived.
test('after Esc the next call says whether variables were lost', async ($, on) => {
  const kernel = fakeKernel(on, 'Bash', {})
  let called = () => {}
  let isHanging = true

  on('agent.call', async () => {
    called()
    if (isHanging) await new Promise(() => {})
    return { value: { result: {}, text: 'ran' } }
  })
  on('tool.check', () => ({ decision: 'allow' }))
  for (const [id, process, isLost] of [
    [1, { loses: false }, false],
    [2, { loses: true }, true],
    // The abort landed before the cell got there, or the code blocks the interpreter.
    [3, { loses: false, hangs: true }, true],
  ] as const) {
    const inCall = new Promise<void>(done => (called = done))

    Object.assign(kernel.process, process)
    isHanging = true
    // Never ends, as far as the mod knows.
    void callTool($, `${id}a`).catch(() => {})
    await inCall
    isHanging = false

    const next = callTool($, `${id}b`)

    if (kernel.process.hangs) {
      await sleep(20)
      await kernel.clock.advance(7000)
    }
    expect(String((await next).result).includes('variables from earlier')).toBe(isLost)
  }
})

// A mod's call has no Esc behind it, and the model's code is still at work.
test("another mod's call does not stop code that runs", async ($, on) => {
  let answer = () => {}
  const inCall = new Promise<void>(called => {
    on('agent.call', async () => {
      called()
      await new Promise<void>(done => (answer = done))
      return { value: { result: {}, text: 'ran' } }
    })
  })

  fakeKernel(on, 'Bash', {})

  const first = runCell($)

  await inCall
  expect((await runCell($)).deny).toMatch(/Other code is running/)
  answer()
  expect((await first).result).toBe('ran')
})

// A held copy that came back changed, or a busy service. Nothing was refused.
test('a call that auto mode gave no verdict on is made once more', async ($, on) => {
  const answers: [string[], RegExp, number][] = [
    [['The safety check cannot judge this call in this session'], /^ran/, 2],
    [
      Array(3).fill('The safety check cannot judge this call in this session'),
      /cannot judge/,
      2,
    ],
    [['Blocked by classifier: cannot determine the safety of the script'], /^Blocked/, 1],
  ]
  let denials: string[] = []
  let calls = 0

  fakeKernel(on, 'Bash', { command: 'x' })
  on('agent.call', () => {
    const deny = denials[calls++]

    return { value: deny ? { deny } : { result: {}, text: 'ran' } }
  })
  for (const [given, said, made] of answers) {
    denials = given
    calls = 0
    expect(String((await runCell($)).result)).toMatch(said)
    expect(calls).toBe(made)
  }
})

test('the cell itself is checked once more without a verdict, and runs once', async ($, on) => {
  let denials: string[] = []
  let checks = 0

  const unsure = 'The model is busy, so auto mode cannot determine the safety of Code.'
  const { timeouts } = fakeKernel(on, 'Bash', { command: 'x' })

  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))
  on('tool.check', () => {
    const reason = denials[checks++]

    return reason ? { decision: 'deny', reason } : { decision: 'allow' }
  })
  for (const [given, made, ran] of [
    [[unsure], 2, 1],
    [[unsure, unsure, unsure], 2, 0],
    [['Blocked by classifier: cannot determine the safety of the script'], 1, 0],
  ] as const) {
    denials = [...given]
    checks = 0
    timeouts.length = 0
    await callTool($, `t${made}${ran}`)
    expect([checks, timeouts.length]).toEqual([made, ran])
  }
})

test('the code does not read the line about a cd', async ($, on) => {
  const notice = 'Shell cwd was reset to /project'
  let value: { text: string; result: unknown; isError?: true } = {
    text: `out\n${notice}`,
    result: {},
  }

  fakeKernel(on, 'Bash', { command: 'cd /; x' })
  on('agent.call', () => ({ value }) as never)
  expect((await runCell($)).result).toBe('out')
  value = { text: notice, result: {} }
  expect((await runCell($)).result).toBe('(no output)')
  value = { text: `${notice}\nmore`, result: {} }
  expect((await runCell($)).result).toBe(`${notice}\nmore`)
})

test('a compaction is told of variables that outlive it', async ($, on) => {
  const told: (string | undefined)[] = []
  const messages = [{ role: 'user' as const, text: 'x', toolUses: [] }]
  const compaction = {
    trigger: 'manual',
    instructions: 'the plan',
    messages,
  } as const

  fakeKernel(on, 'Bash', { command: 'x' })
  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))
  on('session.compact', (_, e) => {
    told.push(e.instructions)
    return { messages }
  })
  await $.session.compact(compaction)
  await runCell($)
  await $.session.compact(compaction)
  expect(told[0]).toBe('the plan')
  expect(told[1]).toMatch(/^the plan\n.*variables outlive this summary \(python\)/)
})

test('a drawing that fails does not cost the result of code that ran', async () => {
  const fail = () => {
    throw new Error('no screen')
  }

  setNotice('a line by the prompt')
  await publish({ ui: { status: fail }, clock: { every: fail } } as never)
  setNotice(undefined)
})

test(
  'a session without the tool goes on, is told, and keeps Bash for code',
  { options: { steer: 'deny' } },
  async ($, on) => {
    const toasts: string[] = []

    on('tool.register', () => ({ deny: 'the name is taken' }))
    on('ui.toast', (_, e) => {
      toasts.push(e.text)
      return { value: undefined }
    })
    on('tool.check', () => ({ decision: 'allow' }))
    on('tool.call', () => ({ result: {}, text: 'ran' }))
    on('session.start', () => ({ cwd: '/' }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    expect(toasts).toEqual([expect.stringMatching(/did not take .*the name is taken/)])
    expect((await $.tool.call(bashCall)).deny).toBe(undefined)
  },
)

test('after /clear the tool is registered again only if what is here changed', async ($, on) => {
  let exitCode = 0
  const { registered: texts } = fakeKernel(on, 'Bash', {})

  on('command.register', () => ({ value: { command: 'codecell' } }))
  on('process.run', () => ({
    value: {
      exitCode,
      stdout: '',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  const clearAndAsk = async () => {
    await $.session.end({
      reason: 'clear',
      sessionId: 's1',
      resume: { id: 's1' },
    } as never)
    await $.prompt.submit({ text: 'go' } as never)
  }

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clearAndAsk()
  expect(texts.length).toBe(1)
  exitCode = 1
  await clearAndAsk()
  expect(texts.length).toBe(2)
  expect(texts[1]).toContain('Not found here: python, ts (Bun).')
})

test('rules and hooks that still have the old name are told of', async () => {
  const $ = (settings: object) =>
    ({
      settings: { read: async () => settings },
    }) as never

  expect(
    await oldNameNotice(
      $({
        permissions: { deny: ['Code'], allow: ['Code(x)', 'CodeReview'] },
        hooks: { PreToolUse: [{ matcher: 'Bash|Code' }], Stop: [{}] },
      }),
    ),
  ).toMatch(/in permissions\.deny, permissions\.allow, hooks\.PreToolUse:/)
  expect(
    await oldNameNotice($({ permissions: { deny: [TOOL] }, hooks: { Stop: [{}] } })),
  ).toBe(undefined)

  for (const [matcher, isOld] of [
    ['Bash, Code', true],
    ['^Code$', true],
    ['^(Bash|Code)$', true],
    // These see the new name too.
    ['Code$', false],
    ['.*', false],
    ['*', false],
  ] as const)
    expect(
      (await oldNameNotice($({ hooks: { PreToolUse: [{ matcher }] } }))) !== undefined,
    ).toBe(isOld)
})

// The call that waits can be aborted too: a second Esc.
test('an interpreter whose stop was cut short can be stopped again', async () => {
  const cut = () => Promise.reject(new Error('aborted'))
  const never = () => new Promise(() => {})
  const kernel = { token: {}, pending: '', errors: '', cells: 1, isBusy: true }

  expect(
    await settle(
      { process: { send: never }, clock: { sleep: cut } } as never,
      kernel as never,
    ),
  ).toBe(false)
  expect('settling' in kernel && kernel.settling).toBe(undefined)
})

test("a subagent's interpreters end with its turn, and it is told", async ($, on) => {
  const { process } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))
  await runCell($)
  await runCell($, { agentId: 'a1' })
  await endTurn($, 'answer', 'a1')
  expect(process.closed).toBe(1)

  // A message resumed it.
  expect((await runCell($, { agentId: 'a1' })).result).toMatch(/closed when your last/)
  expect((await runCell($, { agentId: 'a1' })).result).not.toMatch(/closed/)
})

// The engine refuses each call that a mod makes under one.
test('a teammate or a workflow agent does not get the tool, a subagent does', async ($, on) => {
  const provider = { plugin: 'codecell', tier: 'user' } as const

  on('tool.offer', () => ({ isOffered: true }))
  on('agent.list', () => ({
    value: [agent('t1', 'running', 'in_process_teammate'), agent('a1', 'running')],
  }))
  for (const [agentId, isOffered] of [
    [undefined, true],
    ['a1', true],
    ['t1', false],
    // A workflow's agent is in no list.
    ['wf1', false],
  ] as const)
    expect(await $.tool.offer({ tool: TOOL, provider, for: 'list', agentId })).toEqual({
      isOffered,
    })
})

test('a job’s output goes to the subagent that started it, else to the model', async ($, on) => {
  const { process } = fakeKernel(on, 'Bash', { command: 'ls' })
  const callers: unknown[] = []
  const sent: string[] = []
  const prompts: string[] = []
  let status: Parameters<typeof agent>[1] = 'completed'
  let isDelivered = true

  on('agent.call', (_, e) => {
    callers.push(e.agentId)
    return { value: { result: {}, text: 'JOB OUTPUT' } }
  })
  on('agent.list', () => ({ value: [agent('a1', status)] }))
  on('session.send', (_, e) => {
    sent.push(`${e.to} ${e.text}`)
    return isDelivered ? { isDelivered } : { isDelivered, reason: 'REASON' }
  })
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })

  const started = await runCell($, { background: true, agentId: 'a1' })

  expect(started.result).toMatch(/^Started job/)
  await until(() => sent.length > 0)
  // The job's own tool calls are the subagent's too, so its rules hold.
  expect(callers).toEqual(['a1'])
  expect(sent[0]).toMatch(/^a1 Background Code job\d+ ended \(ok\)[\s\S]*JOB OUTPUT/)
  expect(prompts).toEqual([])

  // A hook keeps the output from it: the main conversation does not get it instead.
  isDelivered = false
  await runCell($, { background: true, agentId: 'a1' })
  await until(() => prompts.length > 0)
  expect(sent.length).toBe(2)
  expect(prompts[0]).toMatch(/^A subagent started this run .* kept out .*: REASON/)
  expect(prompts[0]).not.toMatch(/JOB OUTPUT/)

  // A stopped one is not woken.
  status = 'killed'
  await runCell($, { background: true, agentId: 'a1' })
  await until(() => prompts.length > 1)
  expect(sent.length).toBe(2)
  expect(prompts[1]).toMatch(/JOB OUTPUT/)
  expect(process.closed).toBe(3)
})

// The aborted call's own `$` calls reject, its close of the new process too.
test('a process that was still starting at Esc is closed at the turn’s end', async ($, on) => {
  const { process } = fakeKernel(on, 'Bash', {})

  process.isAborted = true
  expect((await runCell($)).deny).toMatch(/did not start/)
  expect(process.closed).toBe(0)

  await endTurn($, 'aborted')
  expect(process.closed).toBe(1)
})

// The engine passes such a call on, and it would wait for a cell that never ran.
test('a call with input that does not fit is refused', async $ => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{}, /"code" is missing/],
    [{ code: '1', language: 'ruby' }, /language is/],
    [{ code: '1', background: 'false' }, /true or false/],
    [{ code: '1', title: 5 }, /title is/],
  ]

  for (const [input, refusal] of cases)
    expect(
      (await $.tool.call({ tool: TOOL, tool_use_id: 't1', ...input } as never)).deny,
    ).toMatch(refusal)
  // Nor what a hook left of it after the check, which would hang the interpreter.
  expect((await $.tool.run({ tool: TOOL, tool_use_id: 't1' } as never)).deny).toMatch(
    /"code" is missing/,
  )
})

// After an Esc the engine drops every prompt. Else a hook can have refused the output.
test('a dropped job message comes later, with its output only after Esc', async ($, on) => {
  fakeKernel(on, 'Bash', { command: 'ls' })
  on('agent.call', () => ({ value: { result: {}, text: 'JOB OUTPUT' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', () => ({ drop: 'REASON' }))

  const session = mock.session(on)

  for (const [reason, told] of [
    ['aborted', /JOB OUTPUT/],
    ['answer', /kept out of the conversation: REASON/],
  ] as const) {
    const before = session.appended().length

    await endTurn($, reason)
    await runCell($, { background: true })
    await until(() => session.appended().length > before)
    expect(JSON.stringify(session.appended().slice(before))).toMatch(told)
  }
  expect(JSON.stringify(session.appended()).match(/JOB OUTPUT/g)?.length).toBe(1)
})

test('a reload names the jobs it ended', async ($, on) => {
  fakeKernel(on, 'Bash', { command: 'slow' })
  on('agent.call', () => new Promise(() => {}))
  on('command.register', () => ({ value: { command: 'codecell' } }))

  const session = mock.session(on)

  await runCell($, { background: true, code: 'build()' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(session.appended())).toMatch(/job1 \(build\(\)\) ended without/)
})

test('a cleared conversation takes its interpreters and jobs with it', async ($, on) => {
  const prompts: string[] = []
  const { process } = fakeKernel(on, 'Bash', { command: 'ls' })
  let isSlow = false

  on('agent.call', async () => {
    if (isSlow) await new Promise(() => {})
    return { value: { result: {}, text: 'ran' } }
  })
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })

  const session = mock.session(on)

  await runCell($)
  isSlow = true
  await runCell($, { background: true })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await sleep(20)
  expect(process.closed).toBe(2)
  expect([...prompts, ...session.appended()]).toEqual([])
})

// `decision`: what a call of Code would meet.
for (const [use, steerMode, decision, isRefused, isHinted] of [
  ['low', 'auto', 'allow', false, false],
  ['balanced', 'auto', 'allow', false, true],
  ['high', 'auto', 'allow', true, false],
  ['high', 'auto', 'ask', true, false],
  ['high', 'auto', 'deny', false, false],
  ['max', 'auto', 'allow', true, false],
  // The user's own choice wins over the level's.
  ['balanced', 'deny', 'allow', true, false],
  ['high', 'off', 'allow', false, false],
] as const)
  test(
    `use=${use} steer=${steerMode} decides what inline Python in Bash meets when Code meets ${decision}`,
    { options: { use, steer: steerMode } },
    async ($, on) => {
      on('tool.check', () => ({ decision }))
      on('tool.call', () => ({ result: {}, text: 'ran' }))

      const ran = await $.tool.call(bashCall)

      expect(ran.deny !== undefined).toBe(isRefused)
      expect(JSON.stringify(ran.context ?? []).includes('Next time')).toBe(isHinted)
    },
  )

// Under claude -p nobody answers a dialog, but auto mode does.
for (const mode of ['auto', 'default'])
  test(
    `claude -p in ${mode} mode ${mode === 'auto' ? 'steers' : 'leaves'} inline Python`,
    { options: { steer: 'deny' } },
    async ($, on) => {
      fakeKernel(on, 'Bash', {})
      on('state.get', { plugin: 'engine', key: 'mode' }, () => ({
        value: { value: mode, version: 1 },
      }))
      on('tool.check', () => ({ decision: 'ask' }))
      on('tool.call', () => ({ result: {}, text: 'ran' }))
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
      expect((await $.tool.call(bashCall)).deny !== undefined).toBe(mode === 'auto')
    },
  )

for (const [use, added] of [
  ['low', []],
  ['balanced', ['codecell:when-to-use']],
] as const)
  test(
    `use=${use} ${added.length ? 'adds to' : 'leaves alone'} the system prompt and the Bash description`,
    { options: { use } },
    async ($, on) => {
      on('prompt.compose', () => ({ sections: [] }))
      on('tool.describe', (_, e) => ({ description: e.description }))

      const { description } = await $.tool.describe({
        tool: 'Bash',
        description: 'Runs a command.',
        provider: { plugin: 'engine', tier: 'core' },
      })

      expect(description === 'Runs a command.').toBe(added.length === 0)

      const { sections } = await $.prompt.compose({
        model: 'm',
        promptModel: 'm',
        surfaces: [],
        tools: [TOOL],
        outputStyle: null,
        traits: [],
      })

      expect(sections.map(({ id }) => id)).toEqual([...added])
    },
  )

test(
  'a sandbox that cannot start refuses Code, and then Bash is let through',
  { options: { steer: 'deny', python: 'python3' } },
  async ($, on) => {
    const kernel = fakeKernel(on, 'Bash', {})

    on('tool.call', () => ({ result: {}, text: 'ran' }))
    on('tool.check', () => ({ decision: 'allow' }))
    kernel.process.fails = true

    expect((await runCell($)).deny).toMatch(/^python did not start/)
    // No second try outside the sandbox.
    expect(kernel.opened).toEqual(['in sandbox'])
    expect((await $.tool.call(bashCall)).deny).toBe(undefined)

    kernel.process.fails = false
    await runCell($)
    expect((await $.tool.call(bashCall)).deny).toMatch(
      /Run this with mcp__codecell__Code/,
    )
  },
)
