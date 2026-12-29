import type { MatchedHook } from 'claude-code'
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
 * Where a call would ask, someone must be there to answer.
 */
async function canRunCode($: Hook[0], isInteractive: boolean) {
  const { decision } = await $.tool
    .check({ tool: TOOL, input: { code: '' } })
    .catch(() => ({ decision: 'deny' }))

  return decision === 'allow' || (decision === 'ask' && isInteractive)
}

/**
 * The model's Bash call. The steer option: `deny` refuses inline code in a language
 * that starts here, and `hint` says after a command that starts with some to use the tool.
 */
export async function steerBash(
  $: Hook[0],
  e: Hook[1],
  next: Hook[2],
  { options, broken, isInteractive }: Setup,
) {
  // bash() in a cell is this mod's own call.
  if (next.origin.plugin !== 'engine') return next(e)

  const startedAt = Date.now()
  const mode = readSteer(options)
  // A subagent may not have the tool.
  const found =
    mode === 'off' || e.agentId ? undefined : steer(e.command, mode === 'hint')
  const advice = found && (await canRunCode($, isInteractive)) ? found : undefined
  const language = advice === 'use-ts' ? 'ts' : 'python'
  const isRefused = mode === 'deny' && advice !== undefined && !broken.has(language)
  const ran = isRefused
    ? {
        deny: `Run this with ${TOOL} instead, language "${language}": same code, no shell quoting, and variables stay for the next call. Inside it, bash("...") runs shell commands.`,
      }
    : await next(e)

  // Said once, then at every fifth: each one costs context too.
  const isBig =
    mode !== 'off' &&
    !advice &&
    !e.agentId &&
    ran.deny === undefined &&
    // The text of a long output is only its start.
    ((ran.result as { persistedOutputSize?: number } | undefined)?.persistedOutputSize ??
      ran.text?.length ??
      0) > BIG &&
    outputHints++ % 5 === 0 &&
    (await canRunCode($, isInteractive))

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
  }

  record(usage)
  await save($)

  const hint = isBig
    ? `That output is long. If you need only a part of one like it, run the command with bash() in ${TOOL} next time and print that part.`
    : advice && ran.deny === undefined && hints++ % 5 === 0
      ? `Next time, write a step like this as code in one ${TOOL} call and print only the answer.`
      : undefined

  if (ran.deny !== undefined || !hint) return ran
  return { ...ran, context: [...(ran.context ?? []), hint] }
}
