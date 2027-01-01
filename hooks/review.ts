import type { HookFor } from 'claude-code'
import type { Tally } from './bridge'
import { type CodeInput, TOOL } from './tool'

type Hook = Parameters<HookFor<'tool.judge'>>
type Input = Record<string, unknown>

/** A tool call of a cell, from the cell's side. */
type Asked = {
  tool: string
  input: Input
  agentId?: string
  tally: Tally
  /** What the reviewed code spells out. Undefined when auto mode did not review it. */
  literals?: Set<string>
  /** How its review went, set once. */
  review?: 'covered' | 'checked'
}

const asked = new Set<Asked>()
// The code that auto mode allowed, by tool_use_id, until its call ends.
const reviewed = new Map<string, string>()

/** Whether auto mode's reviewer allowed just this code. An allow rule is no review. */
export const isReviewed = (id: string, code: string) => reviewed.get(id) === code

export const forgetReview = (id: string) => reviewed.delete(id)

/** Lets `judge` find a cell's call while `work` makes it. */
export async function whileAsked<T>(call: Asked, work: () => Promise<T>) {
  asked.add(call)
  try {
    return await work()
  } finally {
    asked.delete(call)
  }
}

// What of a call someone else's text could turn into another one.
const TEXTS: Record<string, string[]> = {
  Bash: ['command'],
  Edit: ['file_path', 'old_string', 'new_string'],
  Write: ['file_path', 'content'],
}
const HARMLESS = ['description', 'timeout', 'replace_all']
// The engine itself tells of these that a call only reads. A fetch says so too, and can
// send data away.
const LOCAL = ['Bash', 'Read', 'Grep', 'Glob']

/** Whether the code spells out all of a call, so that its review was the call's too. */
export function isSpelledOut(tool: string, input: Input, literals: Set<string>) {
  const texts = TEXTS[tool]

  return (
    texts?.every(key => input[key] === '' || literals.has(String(input[key]))) === true &&
    Object.keys(input).every(key => texts.includes(key) || HARMLESS.includes(key))
  )
}

/** Whether a path is the code's, which the engine can have completed before the check. */
const isPathOf = (path: unknown, given: string) =>
  path === given || String(path).endsWith(`/${given.replace(/^(\.|~)\//, '')}`)

/** Whether the checked call is this one, as the code gave it. A hook can change a call. */
const isSame = (call: Asked, { tool, input, agentId }: Hook[1]) =>
  call.tool === tool &&
  call.agentId === agentId &&
  Object.entries(call.input).every(([key, value]) => {
    const now = (input as Input | undefined)?.[key]

    if (typeof value !== 'string') return true
    return key === 'file_path' ? isPathOf(now, value) : now === value
  })

/**
 * Auto mode is about to ask its classifier. Of code that it has allowed, a call that
 * only reads here or that the code spells out is not reviewed a second time. One with
 * text from elsewhere is. Deny rules, ask rules and hooks come before all of this.
 */
export async function judge(_: Hook[0], e: Hook[1], next: Hook[2]) {
  if (e.tool === TOOL) {
    const verdict = await next(e)

    // Another mod's allow is no review.
    if (verdict.decision === 'allow' && verdict.plugin === undefined)
      reviewed.set(e.tool_use_id, (e.input as CodeInput).code)
    return verdict
  }
  if (next.origin.plugin !== 'codecell') return next(e)

  // Two cells can make the same call at once. Then both must cover it.
  const calls = [...asked].filter(call => isSame(call, e))
  const isCovered =
    calls.length > 0 &&
    calls.every(
      ({ tool, input, literals }) =>
        literals !== undefined &&
        ((e.isReadOnly === true && LOCAL.includes(tool)) ||
          isSpelledOut(tool, input, literals)),
    )
  const call = calls.find(({ review }) => review === undefined)

  if (call) {
    call.review = isCovered ? 'covered' : 'checked'
    call.tally[call.review]++
  }
  return isCovered ? { decision: 'allow' as const } : next(e)
}
