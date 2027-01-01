import type { EngineInterface } from 'claude-code'
import { TOOL } from './tool'

const OLD_NAME = 'Code'

/** Whether a hook's matcher is for the old name: a list of names, or a pattern. */
function isOld(matcher = '') {
  if (/^[\w\s,|-]*$/.test(matcher))
    return matcher.split(/[|,]/).some(name => name.trim() === OLD_NAME)

  try {
    const pattern = new RegExp(matcher)

    return pattern.test(OLD_NAME) && !pattern.test(TOOL)
  } catch {
    // One bad pattern hides no other.
    return false
  }
}

type Hooked = Record<string, { matcher?: string }[]>

/**
 * Up to 0.6 the tool was `Code`. A deny rule, an ask rule or a hook that still has that
 * name guards nothing now, and an allow rule allows nothing. Never throws.
 */
export async function oldNameNotice($: EngineInterface) {
  try {
    const { permissions = {}, hooks = {} } = (await $.settings.read()) as {
      permissions?: Record<string, unknown>
      hooks?: Hooked
    }
    const lists = ['deny', 'ask', 'allow'].filter(list =>
      [permissions[list] ?? []]
        .flat()
        .some(rule => rule === OLD_NAME || String(rule).startsWith(`${OLD_NAME}(`)),
    )
    const events = Object.entries(hooks)
      .filter(([, entries]) => entries.some(({ matcher }) => isOld(matcher)))
      .map(([event]) => event)
    const places = [
      ...lists.map(list => `permissions.${list}`),
      ...events.map(event => `hooks.${event}`),
    ]

    return places.length > 0
      ? `The Code tool is now ${TOOL}. Change "${OLD_NAME}" to that in ${places.join(', ')}: the old name has no effect.`
      : undefined
  } catch {
    // A warning is never worth a session's start.
    return undefined
  }
}
