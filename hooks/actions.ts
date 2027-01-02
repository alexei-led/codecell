import type { EngineInterface } from 'claude-code'
import { listJobs } from './jobs'
import { publish } from './live'
import { isProgram, NAMES, problemWith, shown, type Values, write } from './options'
import { held, resetMain } from './pool'

// What changes an interpreter or an option, after a yes.

/** Undefined when there is nobody to ask, as under `claude -p`. */
async function confirm($: EngineInterface, question: string, yes: string) {
  const answer = await $.ui.ask(question, [yes, 'Keep']).catch(() => undefined)

  return answer === undefined ? undefined : answer === yes
}

export async function reset($: EngineInterface) {
  const yes = await confirm(
    $,
    'Reset the idle Code interpreters? Their variables are lost.',
    'Reset',
  )

  if (!yes) return 'Not reset.'
  await resetMain($)
  await publish($)
  return '✓ Idle interpreters reset.'
}

/**
 * Saves options after a check of the values, and after a yes when it costs
 * variables or names a program to run. Returns what happened, for the user.
 */
export async function save(
  $: EngineInterface,
  changes: Partial<Values>,
  current: Values,
) {
  const next = { ...current, ...changes }
  const names = NAMES.filter(name => name in changes && next[name] !== current[name])

  if (names.length === 0) return 'Nothing to change.'
  for (const name of names) {
    const why = problemWith(name, next[name], next)

    if (why) return `✗ Not saved: ${why}.`
  }

  const what = names
    .map(name => `${name} ${shown(name, current[name])} → ${shown(name, next[name])}`)
    .join(', ')
  // Subagents' interpreters too: the reload ends them all.
  const kept = held()
  const isRunning = kept.isRunning || listJobs().length > 0
  const runsProgram = names.some(isProgram)

  if (runsProgram || isRunning || kept.isHeld) {
    const costs = [
      isRunning && 'What runs now ends.',
      (isRunning || kept.isHeld) && 'Interpreters lose their variables.',
      runsProgram && 'The command runs as a program.',
    ].filter(Boolean)
    const yes = await confirm($, `${costs.join(' ')} Save ${what}?`, 'Save')

    if (yes === undefined)
      return '✗ Not saved: not confirmed. /config and --settings work too.'
    if (!yes) return 'Not saved.'
  }

  const { written, why } = await write(
    $,
    Object.fromEntries(names.map(name => [name, next[name]])),
  )

  if (!why) return `✓ Saved: ${what}.`
  return written.length > 0
    ? `✗ Saved ${written.join(', ')}, but not ${why}.`
    : `✗ Not saved: ${why}.`
}
