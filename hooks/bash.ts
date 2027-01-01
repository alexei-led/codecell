import type { MatchedHook } from 'claude-code'
import { readMode } from './automode'
import { sizeOf } from './bridge'
import type { Setup } from './code'
import { readSteer } from './levels'
import { steer } from './steer'
import { TOOL } from './tool'
import { record, save, type Usage } from './usage'

type Hook = Parameters<MatchedHook<'tool.call', { tool: 'Bash' }>>

let hints = 0
let outputHints = 0
/** Characters of a Bash output that code would mostly have kept out. */
const BIG = 10_000

/**
 * Whether the model can run code instead: it has the tool, and no rule refuses it.
 * Where a call would ask, someone must be there to answer, or auto mode.
 */
async function canRunCode($: Hook[0], { isInteractive, isMissing }: Setup) {
  if (isMissing) return false

  const { decision } = await $.tool
    .check({ tool: TOOL, input: { code: '' } })
    .catch(() => ({ decision: 'deny' }))

  if (decision !== 'ask') return decision === 'allow'
  return isInteractive || (await readMode($)) === 'auto'
}

/**
 * The model's Bash call. The steer option: `deny` refuses inline code in a language
 * that starts here, and `hint` says after a command that starts with some to use the tool.
 */
export async function steerBash($: Hook[0], e: Hook[1], next: Hook[2], setup: Setup) {
  // bash() in a cell is this mod's own call.
  if (next.origin.plugin !== 'engine') return next(e)

  const { options, broken } = setup
  const startedAt = Date.now()
  const mode = readSteer(options)
  // A subagent may not have the tool.
  const found =
    mode === 'off' || e.agentId ? undefined : steer(e.command, mode === 'hint')
  const advice = found && (await canRunCode($, setup)) ? found : undefined
  const language = advice === 'use-ts' ? 'ts' : 'python'
  const isRefused = mode === 'deny' && advice !== undefined && !broken.has(language)
  const ran = isRefused
    ? {
        deny: `Run this with ${TOOL} instead, language "${language}": same code, no shell quoting, and variables stay for the next call. Inside it, bash("...") runs shell commands.`,
      }
    : await next(e)

  const fullChars = ran.deny === undefined ? sizeOf(ran) : 0
  const isBig =
    mode !== 'off' &&
    !advice &&
    !e.agentId &&
    fullChars > BIG &&
    (await canRunCode($, setup))
  // Said once, then at every fifth of its kind: each one costs context too.
  const hint = isBig
    ? outputHints++ % 5 === 0
      ? `That output is long. If you need only a part of one like it, run the command with bash() in ${TOOL} next time and print that part.`
      : undefined
    : advice && ran.deny === undefined && hints++ % 5 === 0
      ? `Next time, write a step like this as code in one ${TOOL} call and print only the answer.`
      : undefined

  const usage: Usage = {
    tool: 'Bash',
    outcome: next.signal.aborted
      ? 'interrupted'
      : ran.deny !== undefined
        ? 'denied'
        : ran.isError
          ? 'error'
          : 'ok',
    codeChars: e.command.length,
    outputChars: (ran.deny ?? ran.text ?? '').length,
    totalMs: Date.now() - startedAt,
    isSubagent: e.agentId !== undefined,
    advice: advice ?? (isBig ? 'big-output' : undefined),
    isHinted: hint !== undefined,
    fullChars,
  }

  record(usage)
  await save($)

  if (ran.deny !== undefined || !hint) return ran
  return { ...ran, context: [...(ran.context ?? []), hint] }
}
