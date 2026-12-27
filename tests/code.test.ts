import { expect, mock, test } from 'claude-code/testing'
import { readLimits } from '../hooks/limits'
import { steer } from '../hooks/steer'
import { codeTool } from '../hooks/tool'
import { fakeKernel, runCell, sleep, usageLog } from './fake-kernel'

// $.tool.call would skip deny rules, the dialog and auto mode's classifier.
test("a call from Python is the agent's own, and a refusal holds", async ($, on) => {
  const unchecked: string[] = []

  fakeKernel(on, 'Bash', { command: 'forbidden' })
  on('agent.call', () => ({ value: { deny: 'Bash(forbidden)' } }))
  on('tool.call', (_, e) => {
    unchecked.push(e.tool)
    return { result: {} }
  })

  expect((await runCell($)).result).toBe('Bash(forbidden)')
  expect(unchecked).toEqual([])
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
    ['Code', { code: '1' }, 'a cell cannot start another cell'],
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
})

test('the time limit is the default, or what is asked up to the most', async ($, on) => {
  const { timeouts } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))

  await runCell($)
  await runCell($, { timeout: 300 })
  await runCell($, { timeout: 9000 })
  expect(timeouts).toEqual([120, 300, 600])
})

test('a background run returns at once and its output comes as a message', async ($, on) => {
  const OUTPUT = 'SECRET_OUTPUT </code-output>'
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
    /ended \(ok\)[^<]*<code-output>\nSECRET_OUTPUT <\/output>\n<\/code-output>$/,
  )

  const [usage] = saved.map(line => JSON.parse(line))

  expect(usage.innerCalls).toEqual({ Bash: 1 })
  expect(usage.innerChars).toBe(OUTPUT.length)
  expect(saved.join().includes('SECRET')).toBe(false)
})

// Without the flag the engine runs an added tool unasked. A project's settings can
// turn the sandbox on, so that is no reason to leave it out.
test('Code asks for permission, in a sandbox too', () => {
  for (const isSandboxed of [false, true])
    expect(codeTool(isSandboxed, readLimits({})).isDestructive).toBe(true)
})

test('only commands that code replaces are steered', () => {
  const cases: [string, ReturnType<typeof steer>][] = [
    ["python3 -c 'print(1)'", 'use-python'],
    ['cd app && python3 - <<EOF\nprint(1)\nEOF', 'use-python'],
    ['gh pr list --json number | python3 -Ic "import json"', 'use-python'],
    ["node -e 'console.log(1)'", 'use-ts'],
    ['cat x.json | bun --smol -e "await 1"', 'use-ts'],
    ['bun test -e2e', undefined],
    ['node server.js -p 80', undefined],
    ['for f in *.go; do gofmt -l $f; done', 'could-be-code'],
    ["cat log | grep ERR | awk '{print $2}' | sort | uniq -c", 'could-be-code'],
    ['python3 manage.py migrate', undefined],
    ['uv run python -c "import app"', 'use-python'],
    ['cd ../other && uv run python -c "import app"', undefined],
    ['uv run --with rich python -c "import rich"', undefined],
    ['uv run pytest -c conf.ini', undefined],
    ['git log --oneline | head -5', undefined],
    ['go test ./... 2>&1 | tail -20', undefined],
    ['git commit -m "wait for it; do not merge"', undefined],
  ]

  for (const [command, advice] of cases) expect(steer(command)).toBe(advice)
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

  expect((await runCell($)).deny).toMatch(/process exited and its variables are lost/)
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
  for (const [process, isLost] of [
    [{ loses: false }, false],
    [{ loses: true }, true],
    // The abort landed before the cell got there, or the code blocks the interpreter.
    [{ loses: false, hangs: true }, true],
  ] as const) {
    const inCall = new Promise<void>(done => (called = done))

    Object.assign(kernel.process, process)
    isHanging = true
    // Never ends, as far as the mod knows.
    void runCell($).catch(() => {})
    await inCall
    isHanging = false

    const next = runCell($)

    await sleep(20)
    await kernel.clock.advance(7000)
    expect(String((await next).result).includes('variables from earlier')).toBe(isLost)
  }
})

// The engine passes such a call on, and it would wait for a cell that never ran.
test('a call without code or with an unknown language is refused', async $ => {
  for (const input of [{}, { code: '1', language: 'ruby' }])
    expect(
      (await $.tool.call({ tool: 'Code', tool_use_id: 't1', ...input } as never)).deny,
    ).toMatch(/"code" is missing|language is/)
})

test('a job that ends after Esc still gives the model its output', async ($, on) => {
  fakeKernel(on, 'Bash', { command: 'ls' })
  on('agent.call', () => ({ value: { result: {}, text: 'JOB OUTPUT' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', () => ({ drop: 'the session was stopped' }))

  const session = mock.session(on)

  await runCell($, { background: true })
  await sleep(30)
  expect(JSON.stringify(session.appended())).toMatch(/JOB OUTPUT/)
})

const PYTHON_INLINE = "python3 -c 'print(1)'"
const bashCall = { tool: 'Bash', tool_use_id: 'b1', command: PYTHON_INLINE } as const

for (const [steerMode, isRefused, isHinted] of [
  ['off', false, false],
  ['hint', false, true],
  ['deny', true, false],
] as const)
  test(
    `steer=${steerMode} decides what inline Python in Bash meets`,
    { options: { steer: steerMode } },
    async ($, on) => {
      on('tool.call', () => ({ result: {}, text: 'ran' }))

      const ran = await $.tool.call(bashCall)

      expect(ran.deny !== undefined).toBe(isRefused)
      expect(JSON.stringify(ran.context ?? []).includes('Next time')).toBe(isHinted)
    },
  )

test(
  'a sandbox that cannot start refuses Code, and then Bash is let through',
  { options: { steer: 'deny', python: 'python3' } },
  async ($, on) => {
    const kernel = fakeKernel(on, 'Bash', {})

    on('tool.call', () => ({ result: {}, text: 'ran' }))
    kernel.process.fails = true

    expect((await runCell($)).deny).toMatch(/^python did not start/)
    // No second try outside the sandbox.
    expect(kernel.opened).toEqual(['in sandbox'])
    expect((await $.tool.call(bashCall)).deny).toBe(undefined)
  },
)
