import type { EngineInterface } from 'claude-code'
import type { Language, Outcome } from '../types'
import type { Tally } from './bridge'
import type { Done, Kernel } from './kernel'
import type { Advice } from './steer'

/** One call by the model. Sizes and times only: no code, command or output. */
export type Usage = {
  tool: 'Code' | 'Bash'
  outcome: Outcome
  /** Characters the model wrote and read. */
  codeChars: number
  outputChars: number
  totalMs: number
  isSubagent?: boolean
  // Code
  language?: Language
  isBackground?: boolean
  isSandboxed?: boolean
  printedBytes?: number
  runMs?: number
  /** The permission check: rules, the classifier or a dialog. */
  waitMs?: number
  innerCalls?: Record<string, number>
  /** What inner calls returned to the code instead of to the model. */
  innerChars?: number
  innerMs?: number
  // Bash
  advice?: Advice
}

export function outcomeOf(done: Done | undefined, { isKilled }: Kernel): Outcome {
  if (done === undefined) return isKilled ? 'interrupted' : 'crashed'
  return done.stopped ?? (done.ok ? 'ok' : 'error')
}

export const inner = ({ calls, chars, ms }: Tally) => ({
  innerCalls: calls,
  innerChars: chars,
  innerMs: ms,
})

// Some months of records. At the limit the older half goes.
const KEEP = `umask 077
cat >> "$1"
if [ "$(wc -c < "$1")" -gt 10000000 ]; then
  tail -c 5000000 "$1" | tail -n +2 > "$1.new" && mv "$1.new" "$1"
fi`

let unsaved: (Usage & { at: string })[] = []

export function record(usage: Usage) {
  unsaved.push({ at: new Date().toISOString(), ...usage })
}

/**
 * Appends what was recorded to usage.jsonl in the plugin's data folder. Never
 * fails a call: an interrupted one cannot write, and the turn's end does it.
 */
export async function save($: EngineInterface) {
  const saving = unsaved

  if (saving.length === 0) return
  unsaved = []
  try {
    const [session, prompt, model, env] = await Promise.all([
      $.session.id(),
      $.session.turns(),
      $.session.model(),
      $.process.hookEnv(),
    ])
    const lines = saving.map(
      usage => `${JSON.stringify({ session, prompt, model, ...usage })}\n`,
    )

    await $.process.run(
      ['sh', '-c', KEEP, 'sh', `${env.CLAUDE_PLUGIN_DATA}/usage.jsonl`],
      {
        stdin: lines.join(''),
      },
    )
  } catch {
    unsaved = [...saving, ...unsaved].slice(-200)
  }
}
