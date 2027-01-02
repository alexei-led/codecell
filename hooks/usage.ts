import type { EngineInterface } from 'claude-code'
import type { Language, Outcome } from '../types'
import { readMode } from './automode'
import type { Tally } from './bridge'
import type { Done, Kernel } from './kernel'
import type { Advice } from './steer'
import { getManifest } from './versions'

/** One call by the model. Sizes, times and names only: no code, command or output. */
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
  /** Until an interpreter was ready. */
  startMs?: number
  innerCalls?: Record<string, number>
  /** What inner calls returned to the code instead of to the model. */
  innerChars?: number
  innerMs?: number
  innerFailed?: number
  /** In auto mode: inner calls that the review of the code covered, and that had their own. */
  innerCovered?: number
  innerChecked?: number
  innerCharsByTool?: Record<string, number>
  /** The most inner calls under way at once, and the time that running them so saved. */
  parallelPeak?: number
  parallelSavedMs?: number
  /** A command's output reached the code without a part of it. */
  isCut?: boolean
  /** The class of the error that ended the code. */
  errorKind?: string
  // Bash
  /** What Code could have done better, whether or not the model was told. */
  advice?: Advice | 'big-output'
  isHinted?: boolean
  /** All of the output. `outputChars` is what the model got of a long one. */
  fullChars?: number
}

// Only these names are recorded: a class of the code's own could say anything.
const KINDS = new Set(
  [
    'ArithmeticError AssertionError AttributeError EOFError FileExistsError',
    'FileNotFoundError ImportError IndentationError IndexError IsADirectoryError',
    'JSONDecodeError KeyError KeyboardInterrupt LookupError MemoryError',
    'ModuleNotFoundError NameError NotADirectoryError OSError OverflowError',
    'PermissionError RangeError RecursionError ReferenceError RuntimeError',
    'SyntaxError SystemExit TimeoutError TypeError UnboundLocalError',
    'UnicodeDecodeError ValueError ZeroDivisionError AggregateError Error',
  ]
    .join(' ')
    .split(' '),
)

/**
 * The class that the kernel named, if it is on the fixed list, else `other`. Code can
 * throw an error whose name is no string.
 */
export function errorKind(name: unknown) {
  if (typeof name !== 'string') return 'other'
  if (name.startsWith('ToolError'))
    return /^ToolError: (Bash|Read|Edit|Write|edit)$/.test(name) ? name : 'ToolError'
  return KINDS.has(name) ? name : 'other'
}

export function outcomeOf(done: Done | undefined, { isKilled }: Kernel): Outcome {
  if (done === undefined) return isKilled ? 'interrupted' : 'crashed'
  return done.stopped ?? (done.ok ? 'ok' : 'error')
}

export const inner = (tally: Tally) => ({
  innerCalls: tally.calls,
  innerChars: tally.chars,
  innerMs: tally.ms,
  innerFailed: tally.failed,
  innerCovered: tally.covered,
  innerChecked: tally.checked,
  innerCharsByTool: tally.charsBy,
  parallelPeak: tally.peak,
  // The calls' own times, less the time that the code waited for them.
  parallelSavedMs: Math.max(0, tally.ms - tally.waitedMs),
  isCut: tally.cut.size > 0,
})

// Some months of records. At the limit the older half goes.
const KEEP = `umask 077
cat >> "$1"
if [ "$(wc -c < "$1")" -gt 10000000 ]; then
  tail -c 5000000 "$1" | tail -n +2 > "$1.new.$$" && mv "$1.new.$$" "$1"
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
    const [session, prompt, model, env, root, manifest, mode] = await Promise.all([
      $.session.id(),
      $.session.turns(),
      $.session.model(),
      $.process.hookEnv(),
      $.session.root().catch(() => ''),
      getManifest($).catch(() => undefined),
      readMode($),
    ])
    const where = {
      session,
      prompt,
      model,
      mode,
      project: root.split('/').at(-1),
      version: manifest?.version,
    }
    const lines = saving.map(usage => `${JSON.stringify({ ...where, ...usage })}\n`)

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
