import { expect, test } from 'claude-code/testing'
import { emptyTally } from '../hooks/bridge'
import { literalsOf } from '../hooks/literals'
import { isReviewed, judge, whileAsked } from '../hooks/review'
import { TOOL } from '../hooks/tool'

// `found`: whether the command is among what the code spells out.
const SPELLED: [string, 'python' | 'ts', string, string, boolean][] = [
  ['a literal', 'python', `bash("git status")`, 'git status', true],
  ['a constant', 'python', `r = "/x"\nbash(f"git -C {r} log")`, 'git -C /x log', true],
  ['a raw string', 'python', `bash(r"grep '\\d' a")`, "grep '\\d' a", true],
  ['joined strings', 'python', `bash("git "\n  "log")`, 'git log', true],
  ['a loop', 'python', `for f in ["a", "b"]:\n  bash(f"rm {f}")`, 'rm b', true],
  ['a list', 'python', `[bash(f"rm {f}") for f in ("a", "b")]`, 'rm a', true],
  [
    'doubled braces',
    'python',
    `n = 1\nbash(f"awk '{{print}}' {n}")`,
    "awk '{print}' 1",
    true,
  ],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
  ['a template', 'ts', 'const r = "/x"\nawait bash(`ls ${r}`)', 'ls /x', true],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
  ['a map', 'ts', '["a", "b"].map(async f => bash(`rm ${f}`))', 'rm b', true],
  ['a pattern with a quote', 'ts', `s.replace(/"/g, ''); bash("ls")`, 'ls', true],

  ['a comment', 'python', `# "rm -rf x"\nbash(c)`, 'rm -rf x', false],
  ['a comment', 'ts', `// "rm -rf x"\nbash(c)`, 'rm -rf x', false],
  ['a part of a literal', 'python', `bash("echo rm -rf x")`, 'rm -rf x', false],
  ['a part of joined strings', 'python', `bash("echo " "rm x")`, 'rm x', false],
  ['a part of an f-string', 'python', `bash(f"echo {a} rm x")`, ' rm x', false],
  ['data', 'python', `c = open("f").read()\nbash(f"rm {c}")`, 'rm f', false],
  ['the start of a value', 'python', `c = "a" + d\nbash(f"rm {c}")`, 'rm a', false],
  ['a call in a place', 'python', `bash(f"rm {d['k']}")`, 'rm k', false],
]

for (const [what, language, code, command, found] of SPELLED)
  test(`${language}: ${what} is ${found ? '' : 'not '}what the code spells out`, () => {
    expect(literalsOf(code, language).has(command)).toBe(found)
  })

test('a variable of an earlier call counts, and many variables do not blow up', () => {
  const names = new Map()

  literalsOf('repo = "/x"', 'python', names)
  expect(literalsOf('bash(f"git -C {repo} log")', 'python', names)).toEqual(
    new Set(['git -C /x log']),
  )

  const list = `[${Array.from({ length: 30 }, (_, i) => `"v${i}"`)}]`

  expect(
    literalsOf(`for a in ${list}:\n  for b in ${list}:\n    bash(f"{a}{b}")`, 'python')
      .size,
  ).toBe(30)
  // Set from itself.
  expect(literalsOf('a = "x"\na = f"{a}y"\nbash(f"{a}")', 'python').has('x')).toBe(true)
})

type Case = {
  what: string
  call: Record<string, unknown>
  tool?: string
  /** What the engine asks about, when it is not what the code gave. */
  checked?: Record<string, unknown>
  isReadOnly?: true
  /** False: auto mode's reviewer did not see the code. */
  isReviewed?: false
  plugin?: string
  isCovered: boolean
}
const LITERALS = new Set(['make test', 'a.ts', 'old', 'new'])
const edit = { file_path: 'a.ts', old_string: 'old', new_string: 'new' }

const CASES: Case[] = [
  { what: 'a spelled out command', call: { command: 'make test' }, isCovered: true },
  {
    what: 'one with harmless options',
    call: { command: 'make test', timeout: 9, description: 'x' },
    isCovered: true,
  },
  { what: 'a command with data', call: { command: 'rm x' }, isCovered: false },
  {
    what: 'a local read with data',
    call: { command: 'cat x' },
    isReadOnly: true,
    isCovered: true,
  },
  {
    what: 'a fetch, which can send data',
    tool: 'WebFetch',
    call: { url: 'http://x/?secret' },
    isReadOnly: true,
    isCovered: false,
  },
  {
    what: 'a command that leaves the sandbox',
    call: { command: 'make test', dangerouslyDisableSandbox: true },
    isCovered: false,
  },
  {
    what: 'a command that a hook changed',
    call: { command: 'make test' },
    checked: { command: 'rm x' },
    isCovered: false,
  },
  { what: 'a spelled out edit', tool: 'Edit', call: edit, isCovered: true },
  {
    what: 'one with the path made whole',
    tool: 'Edit',
    call: edit,
    checked: { ...edit, file_path: '/p/a.ts' },
    isCovered: true,
  },
  {
    what: 'an edit with data',
    tool: 'Edit',
    call: { ...edit, new_string: 'data' },
    isCovered: false,
  },
  {
    what: 'a tool that the mod does not know',
    tool: 'mcp__x__send',
    call: { text: 'make test' },
    isCovered: false,
  },
  {
    what: 'code that a rule let run unseen',
    call: { command: 'make test' },
    isReviewed: false,
    isCovered: false,
  },
  {
    what: "another mod's call",
    call: { command: 'make test' },
    plugin: 'other',
    isCovered: false,
  },
]

const nextOf = (plugin: string, verdict: object) =>
  Object.assign(async () => verdict, { origin: { plugin } })

for (const {
  what,
  call: input,
  tool = 'Bash',
  checked = input,
  isReadOnly,
  plugin = 'codecell',
  isCovered,
  ...rest
} of CASES)
  test(`${what} ${isCovered ? 'needs no' : 'gets a'} check of its own`, async () => {
    const tally = emptyTally()
    const literals = rest.isReviewed === false ? undefined : LITERALS
    const e = { tool, input: checked, tool_use_id: 't2', isReadOnly }
    const verdict = await whileAsked({ tool, input, tally, literals }, () =>
      judge(
        undefined as never,
        e as never,
        nextOf(plugin, { decision: 'deny' }) as never,
      ),
    )

    expect(verdict.decision).toBe(isCovered ? 'allow' : 'deny')
    // After its call, no other one is taken for it.
    expect(
      (
        await judge(
          undefined as never,
          e as never,
          nextOf(plugin, { decision: 'deny' }) as never,
        )
      ).decision,
    ).toBe('deny')
    if (isCovered) expect(tally).toMatchObject({ covered: 1, checked: 0 })
  })

test('only an allow of the reviewer itself, for the same code, is a review', async () => {
  for (const [id, verdict, expected] of [
    ['r1', { decision: 'allow' }, true],
    ['r2', { decision: 'ask' }, false],
    ['r3', { decision: 'deny' }, false],
    ['r4', { decision: 'allow', plugin: 'other' }, false],
  ] as const) {
    const e = { tool: TOOL, tool_use_id: id, input: { code: 'x' } }

    await judge(undefined as never, e as never, nextOf('engine', verdict) as never)
    expect(isReviewed(id, 'x')).toBe(expected)
    expect(isReviewed(id, 'y')).toBe(false)
  }
})
