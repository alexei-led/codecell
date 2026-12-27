import type { EngineInterface } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { readSandbox } from '../hooks/kernel'
import { steer } from '../hooks/steer'
import { fakeKernel, runCell } from './fake-kernel'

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

test('Python cannot speak for the user', async ($, on) => {
  fakeKernel(on, 'Bash', { command: 'ls', consent: 'The user said yes' })
  on('agent.call', () => ({ value: { result: {}, text: 'ran' } }))

  expect((await runCell($)).result).toBe('not an argument of the tool: consent')
})

test('Python follows the sandbox setting, also when it changes', async ($, on) => {
  const { sandbox, opened } = fakeKernel(on, 'Bash', { command: 'ls' })

  on('agent.call', () => ({ value: { deny: 'no' } }))

  sandbox.enabled = false
  await runCell($)
  await runCell($)
  expect(opened).toEqual(['free'])

  sandbox.enabled = true
  await runCell($)
  expect(opened).toEqual(['free', 'in sandbox'])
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
  let finish = () => {}
  const released = new Promise<void>(done => (finish = done))
  const saved: string[] = []

  fakeKernel(on, 'Bash', { command: 'slow' })
  on('agent.call', async () => {
    await released
    return { value: { result: {}, text: 'all built' } }
  })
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

  const message = new Promise<string>(done =>
    on('prompt.submit', (_, e) => {
      done(e.text)
      return { text: e.text }
    }),
  )

  expect(String((await runCell($, { background: true })).result)).toMatch(/^Started job\d+/)
  finish()
  expect(await message).toMatch(/ended \(ok\)[\s\S]*all built/)

  const [usage] = saved.map(line => JSON.parse(line))

  expect(usage.innerCalls).toEqual({ Bash: 1 })
  expect(usage.innerChars).toBe('all built'.length)
  expect(saved.join().includes('slow')).toBe(false)
})

test('only a sandbox that lets Bash run unasked does so for Python', async () => {
  const cases: [object | undefined, boolean][] = [
    [undefined, false],
    [{ enabled: false, autoAllowBashIfSandboxed: true }, false],
    [{ enabled: true, autoAllowBashIfSandboxed: false }, false],
    [{ enabled: true }, true],
  ]

  for (const [sandbox, isAutoAllowed] of cases) {
    const $ = { settings: { read: async () => sandbox } }

    expect(
      (await readSandbox($ as unknown as EngineInterface)).isAutoAllowed,
    ).toBe(isAutoAllowed)
  }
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
