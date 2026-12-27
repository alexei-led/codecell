import type { MatchedHook } from 'claude-code'
import type { Language } from '../types'
import { type Advice, steer } from './steer'
import { TOOL } from './tool'
import { record, save, type Usage } from './usage'

type Hook = Parameters<MatchedHook<'tool.call', { tool: 'Bash' }>>

const isInline = (advice: Advice | undefined) =>
  advice === 'use-python' || advice === 'use-ts'

let hints = 0

/**
 * The model's Bash call. `mode` is the steer option: `deny` refuses inline code in a
 * language that starts here, and any mode but `off` hints at what could be code.
 */
export async function steerBash(
  $: Hook[0],
  e: Hook[1],
  next: Hook[2],
  mode: unknown,
  broken: ReadonlySet<Language>,
) {
  // bash() in a cell is this mod's own call.
  if (next.origin.plugin !== 'engine') return next(e)

  const startedAt = Date.now()
  // A subagent may not have the tool.
  const advice = mode === 'off' || e.agentId ? undefined : steer(e.command)
  const language = advice === 'use-ts' ? 'ts' : 'python'
  const isRefused = mode === 'deny' && isInline(advice) && !broken.has(language)
  const ran = isRefused
    ? {
        deny: `Run this with ${TOOL} instead, language "${language}": same code, no shell quoting, and variables stay for the next call. Inside it, bash("...") runs shell commands.`,
      }
    : await next(e)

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
    advice,
  }

  record(usage)
  await save($)

  if (!advice || ran.deny !== undefined || hints++ % 5 !== 0) return ran
  return {
    ...ran,
    context: [
      ...(ran.context ?? []),
      `Next time, write a step like this as code in one ${TOOL} call and print only the answer.`,
    ],
  }
}
