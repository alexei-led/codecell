import { expect, test } from 'claude-code/testing'
import { emptyTally } from '../hooks/bridge'
import { literalsOf } from '../hooks/literals'
import { judge, reviewedLiterals, whileAsked } from '../hooks/review'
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

  ['a sum', 'python', `r = "/x"\nbash("ls " + r + "/a")`, 'ls /x/a', true],
  ['a sum of sums', 'python', `r = "/x"\nd = r + "/a"\nbash(f"ls {d}")`, 'ls /x/a', true],
  ['a sum in a name', 'python', `r = "/x"\nc = "ls " + r\nbash(c)`, 'ls /x', true],
  [
    'a list of sums',
    'python',
    `r = "/x"\nfor f in [r + "/a", r + "/b"]:\n  bash(f"rm {f}")`,
    'rm /x/b',
    true,
  ],
  ['a sum over two lines', 'ts', `const c = "ls " +\n  "a"\nawait bash(c)`, 'ls a', true],
  ['a sum with data', 'python', `d = "/x" + y()\nbash("rm " + d)`, 'rm /x', false],
  ['a sum with a field', 'python', `d = "/x"\nbash("rm " + d.y)`, 'rm /x', false],
  ['a sum that goes on', 'python', `d = "/x"\nbash("rm " + d * 2)`, 'rm /x', false],
  ['the end of a sum', 'python', `d = "/x"\nbash(y + "rm " + d)`, 'rm /x', false],
  [
    'a name added to itself',
    'python',
    `d = "/"\nd = d + x\nbash("rm " + d)`,
    'rm /',
    false,
  ],
  ['a sum of numbers', 'python', `n = 1 + 2\nbash(f"kill {n}")`, 'kill 12', false],

  ['a comment', 'python', `# "rm -rf x"\nbash(c)`, 'rm -rf x', false],
  ['a comment', 'ts', `// "rm -rf x"\nbash(c)`, 'rm -rf x', false],
  ['a part of a literal', 'python', `bash("echo rm -rf x")`, 'rm -rf x', false],
  ['a part of joined strings', 'python', `bash("echo " "rm x")`, 'rm x', false],
  ['a part of an f-string', 'python', `bash(f"echo {a} rm x")`, ' rm x', false],
  ['data', 'python', `c = open("f").read()\nbash(f"rm {c}")`, 'rm f', false],
  ['the start of a value', 'python', `c = "a" + d\nbash(f"rm {c}")`, 'rm a', false],
  // A name that is a constant in one place and something else in another.
  ['a name set again', 'python', `d = "/"\nd = x()\nbash(f"rm {d}")`, 'rm /', false],
  ['a name added to', 'python', `d = "/"\nd += x\nbash(f"rm {d}")`, 'rm /', false],
  ['a parameter', 'python', `d = "/"\ndef f(d): bash(f"rm {d}")`, 'rm /', false],
  ['a loop over data', 'python', `d = "/"\nfor d in x: bash(f"rm {d}")`, 'rm /', false],
  ['one of two names', 'python', `a, d = "/", x\nbash(f"rm {d}")`, 'rm /', false],
  ['a name after as', 'python', `d = "/"\nwith x as d: bash(f"rm {d}")`, 'rm /', false],
  [
    'one of a pair after as',
    'python',
    `d = "/"\nwith x as (a, d): bash(f"rm {d}")`,
    'rm /',
    false,
  ],
  [
    'a list with more in it',
    'python',
    `l = ["/"]\nl.append(x)\nfor d in l: bash(f"rm {d}")`,
    'rm /',
    false,
  ],
  [
    'a name in a pattern',
    'python',
    `d = "/"\nmatch x:\n  case [d]: bash(f"rm {d}")`,
    'rm /',
    false,
  ],
  [
    'what a call gets',
    'python',
    `d = (open("/").read())\nbash(f"rm {d}")`,
    'rm /',
    false,
  ],
  [
    'a parameter',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'let d = "/"\nx.map((d: string) => bash(`rm ${d}`))',
    'rm /',
    false,
  ],
  [
    'a name from an object',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'let d = "/"\n;({ d } = x)\nbash(`rm ${d}`)',
    'rm /',
    false,
  ],
  [
    'an object pattern of a loop',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'let d = "/"\nfor (const [i, { d }] of x) bash(`rm ${d}`)',
    'rm /',
    false,
  ],
  [
    'a pattern with a type',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'let d = "/"\nconst { d }: any = x()\nbash(`rm ${d}`)',
    'rm /',
    false,
  ],
  [
    'a pattern in a callback',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'let d = "/"\nf(() => { const { d } = x; bash(`rm ${d}`) })',
    'rm /',
    false,
  ],
  [
    'a constant that calls read too',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'const d = "/"\ntool("Read", { file_path: d })\nif (d === x) bash(`rm ${d}`)',
    'rm /',
    true,
  ],
  [
    'the rest of a pattern',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'let d = "/"\nconst [a, ...d] = x()\nbash(`rm ${d}`)',
    'rm /',
    false,
  ],
  [
    'a rest parameter',
    'ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is the code's own.
    'const l = ["/"]\nf((...l) => l.map(d => bash(`rm ${d}`)))',
    'rm /',
    false,
  ],
  [
    "a key and an argument with a constant's name",
    'python',
    `for f in ["a"]:\n  out[f] = tool("X", f=x)\n  bash(f"rm {f}")`,
    'rm a',
    true,
  ],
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
  // Later data under that name, in any call, ends that.
  literalsOf('repo = input()', 'python', names)
  expect(literalsOf('bash(f"git -C {repo} log")', 'python', names).size).toBe(0)

  const list = `[${Array.from({ length: 30 }, (_, i) => `"v${i}"`)}]`

  expect(
    literalsOf(`for a in ${list}:\n  for b in ${list}:\n    bash(f"{a}{b}")`, 'python')
      .size,
  ).toBe(30)
  // Set from itself.
  expect(literalsOf('a = "x"\na = f"{a}y"\nbash(f"z{a}")', 'python').has('zx')).toBe(
    false,
  )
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
  /** False: no call of the code is this one. */
  isFound?: false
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
    isFound: false,
    isCovered: false,
  },
  {
    what: 'a command that a hook took out of the sandbox',
    call: { command: 'make test' },
    checked: { command: 'make test', dangerouslyDisableSandbox: true },
    isFound: false,
    isCovered: false,
  },
  {
    what: 'a read that leaves the sandbox',
    call: { command: 'cat x', dangerouslyDisableSandbox: true },
    isReadOnly: true,
    isCovered: false,
  },
  {
    what: 'an edit that a hook moved to another folder',
    tool: 'Edit',
    call: edit,
    checked: { ...edit, file_path: '/other/a.ts' },
    isFound: false,
    isCovered: false,
  },
  { what: 'a spelled out edit', tool: 'Edit', call: edit, isCovered: true },
  {
    what: 'one with the path made whole',
    tool: 'Edit',
    call: edit,
    checked: { ...edit, file_path: '/p/a.ts', replace_all: false },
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
    isFound: false,
    isCovered: false,
  },
]

const $ = { session: { root: async () => '/p' } }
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
      judge($ as never, e as never, nextOf(plugin, { decision: 'deny' }) as never),
    )

    expect(verdict.decision).toBe(isCovered ? 'allow' : 'deny')
    // After its call, no other one is taken for it.
    expect(
      (await judge($ as never, e as never, nextOf(plugin, { decision: 'deny' }) as never))
        .decision,
    ).toBe('deny')
    expect(tally).toMatchObject({
      covered: isCovered ? 1 : 0,
      checked: isCovered || rest.isFound === false ? 0 : 1,
    })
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
    expect(reviewedLiterals(id, 'x', 'python') !== undefined).toBe(expected)
    expect(reviewedLiterals(id, 'y', 'python')).toBe(undefined)
  }

  const names = new Map([['c', ['/']]])

  reviewedLiterals('r1', 'x', 'python', names)
  expect(names.get('c')).toEqual(['/'])
  // Such code can set the constant to anything.
  reviewedLiterals('r3', 'x', 'python', names)
  expect(names.get('c')).toEqual([])
})
