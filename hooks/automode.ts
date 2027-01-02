import type { EngineInterface } from 'claude-code'

const isOn = (value?: string) => /^(1|true|yes|on)$/i.test(value ?? '')

/**
 * The variable that turns off auto mode's local check of a call that a mod makes, as
 * bash() and tool() do. Auto mode then has the model repeat the call, which can fail.
 * Seen on Claude Code 2.1.358: DO_NOT_TRACK with and without a gateway, the other two
 * only without one.
 */
async function blocker($: EngineInterface) {
  if (isOn(await $.env.get('DO_NOT_TRACK'))) return 'DO_NOT_TRACK'
  if (await $.env.get('ANTHROPIC_BASE_URL')) return undefined
  if (isOn(await $.env.get('DISABLE_TELEMETRY'))) return 'DISABLE_TELEMETRY'
  if (isOn(await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC')))
    return 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'
  return undefined
}

/** The permission mode, or undefined when the engine does not say. Never throws. */
export async function readMode($: EngineInterface) {
  return $.state.get({ plugin: 'engine', key: 'mode' }).then(
    ({ value }) => value,
    () => undefined,
  )
}

const REVIEWER =
  'Likely cause: the gateway may not serve the model that auto mode reviews the calls of code with. If a retry fails too, set CLAUDE_CODE_AUTO_MODE_MODEL to the full ID of a Claude model that it serves, such as claude-haiku-5-5, and start Claude Code again (claude --resume). Tell the user.'
const NO_TOOL =
  "The code of a subagent has only the subagent's tools, and the `tools` list in its definition lacks this one. Do the step with a tool from that list."
const NO_VERDICT =
  'Nobody refused this call: auto mode came to no verdict on it. A command that the code spells out, as a literal or an f-string or template of constants, needs none. Write a long file with plain code.'

/** What to do about a refusal that is not a rule's, the user's or the classifier's. */
async function adviceOn($: EngineInterface, deny: string) {
  if (/that agent has no tool named/i.test(deny)) return NO_TOOL
  // Without a gateway a failed review is an outage, which passes.
  if (isUnanswered(deny))
    return (await $.env.get('ANTHROPIC_BASE_URL')) ? REVIEWER : undefined
  if (!isUnread(deny)) return undefined

  const name = await blocker($)

  return name
    ? `${NO_VERDICT} Such checks fail more often while ${name} is set. Tell the user.`
    : NO_VERDICT
}

// The engine's whole phrase: the reason of a refusal can have a part of it.
const isUnanswered = (deny: string) =>
  /so auto mode cannot determine the safety of/i.test(deny)

const isUnread = (deny: string) => /safety check cannot judge this call/i.test(deny)

/**
 * Whether auto mode had no verdict on a call, which then did not run: its check could not
 * read the call, or did not answer.
 */
export const isUnjudged = (deny: string) => isUnread(deny) || isUnanswered(deny)

/** Adds to a refusal what to do about it, where that is known. Never throws. */
export async function explain($: EngineInterface, deny: string) {
  const advice = await adviceOn($, deny).catch(() => undefined)

  return advice ? `${deny}\n(${advice})` : deny
}
