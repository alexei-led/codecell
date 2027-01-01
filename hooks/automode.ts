import type { EngineInterface } from 'claude-code'

const isOn = (value?: string) => /^(1|true|yes|on)$/i.test(value ?? '')

/**
 * The variable that leaves auto mode with no check for a call that a mod makes.
 * Seen on Claude Code 2.1.358: DO_NOT_TRACK with and without a gateway, the other
 * two only without one.
 */
async function blocker($: EngineInterface) {
  if (isOn(await $.env.get('DO_NOT_TRACK'))) return 'DO_NOT_TRACK'
  if (await $.env.get('ANTHROPIC_BASE_URL')) return undefined
  if (isOn(await $.env.get('DISABLE_TELEMETRY'))) return 'DISABLE_TELEMETRY'
  if (isOn(await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC')))
    return 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'
  return undefined
}

const advice = (name: string) =>
  `Auto mode cannot check Code calls while ${name} is set. Unset it and start Claude Code again (claude --resume).`

/** The line to keep under the prompt while the mode is auto, else none. Never throws. */
export async function autoModeNotice($: EngineInterface, mode?: string) {
  try {
    const current = mode ?? (await $.state.get({ plugin: 'engine', key: 'mode' })).value
    const name = current === 'auto' ? await blocker($) : undefined

    return name && advice(name)
  } catch {
    // A warning is never worth a session's start.
    return undefined
  }
}

const REVIEWER_ADVICE =
  'The gateway may not serve the model that auto mode reviews Code calls with. If a retry fails too, set CLAUDE_CODE_AUTO_MODE_MODEL to the full ID of a Claude model that it serves, such as claude-haiku-5-5, and start Claude Code again (claude --resume).'

async function causeOf($: EngineInterface, deny: string) {
  // Without a gateway a failed review is an outage, which passes.
  if (/cannot determine the safety of/i.test(deny))
    return (await $.env.get('ANTHROPIC_BASE_URL')) ? REVIEWER_ADVICE : undefined
  if (!/safety check/i.test(deny)) return undefined

  const name = await blocker($)

  return name && advice(name)
}

/** A refusal for a missing or failed safety check gets its likely cause. Never throws. */
export async function explain($: EngineInterface, deny: string) {
  const cause = await causeOf($, deny).catch(() => undefined)

  return cause ? `${deny}\n(Likely cause: ${cause} Tell the user.)` : deny
}
