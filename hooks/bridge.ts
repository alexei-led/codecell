import type { EngineInterface } from 'claude-code'
import { explain, isUnjudged } from './automode'
import { listJobs, stopJob } from './jobs'
import { describe, type ToolRequest } from './kernel'
import { whileAsked } from './review'
import { cut, lineOf } from './text'
import { TOOL } from './tool'

/** The call in a few words: the tool, and its command or the name of its file. */
export function brief(tool: string, input: Record<string, unknown>) {
  const about = String(input.command ?? input.file_path ?? input.path ?? '')
  const what = tool === 'Bash' ? about : about.split('/').at(-1)

  // One clean line: it is drawn, and it goes to the model.
  return cut(lineOf(`${tool.slice(0, 40)} ${what}`), 60)
}

export type ToolReply =
  { text?: string; data?: unknown; saved?: string } | { error: string }

/** A part of a diff, as Edit and Write return it. Each line starts with ` `, `+` or `-`. */
export type Hunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

/** What a cell's own tool calls came to. The names stay in memory. */
export type Tally = {
  calls: Record<string, number>
  chars: number
  ms: number
  /** Calls under way, when the first began, and the time such spells came to. */
  pending: number
  since: number
  waitedMs: number
  /** The most under way at once. */
  peak: number
  /** Calls that failed or were refused, and returned characters by tool. */
  failed: number
  charsBy: Record<string, number>
  /** What was refused, and the start of the error as both kernels print it. */
  refusals: { what: string; why: string }[]
  last?: string
  refused?: string
  /** Commands whose output reached the code without a part of it. */
  cut: Set<string>
  /** What Edit and Write changed, by path. A new file has no hunks. */
  edited: Map<string, Hunk[]>
  /** Commands that asked to run outside the sandbox. */
  unsandboxed: number
  /** In auto mode: calls that the review of the code covered, and that had their own. */
  covered: number
  checked: number
}

export const emptyTally = (): Tally => ({
  calls: {},
  chars: 0,
  ms: 0,
  pending: 0,
  peak: 0,
  failed: 0,
  charsBy: {},
  refusals: [],
  since: 0,
  waitedMs: 0,
  edited: new Map(),
  unsandboxed: 0,
  covered: 0,
  checked: 0,
  cut: new Set(),
})

/** Tells the model that its code did not get all of an output. */
export const cutNote = ({ cut }: Tally) =>
  cut.size > 0
    ? `\n(${[...cut].join(', ')}: Claude Code cut the output before the code got it, so a search of it can miss things. To get all of it, end a command that fails with "; true", or send the output to a file and read that.)`
    : ''

/**
 * Tells the model of refusals that its code did not print, as when Promise.all drops
 * all but the first error, or the line was in the part of the output that was cut.
 */
export function refusedNote({ refusals }: Tally, output: string) {
  // Refusals can share a reason: then the output must hold it once for each.
  const silent = refusals.filter(
    ({ why }) =>
      output.split(why).length - 1 < refusals.filter(other => other.why === why).length,
  )
  const names = [...new Set(silent.map(({ what }) => what))]

  return names.length > 0 ? `\n(Refused in this code: ${names.join(', ')}.)` : ''
}

/** The size of all of an output. The text of a long one is only its start. */
export const sizeOf = (ran: { result?: unknown; text?: string }) =>
  (ran.result as { persistedOutputSize?: number } | undefined)?.persistedOutputSize ??
  ran.text?.length ??
  0

/** Without Bash's line about a `cd`, which ends with each command here. */
const withoutNotice = (text: string) =>
  text.replace(/(^|\n)Shell cwd was reset to [^\n]*\s*$/, '')

/**
 * How long the cell has waited on tools. Its time limit leaves this out, and calls
 * that overlap count once, as in the kernel.
 */
export const waitedMs = ({ pending, since, waitedMs }: Tally, now: number) =>
  waitedMs + (pending > 0 ? now - since : 0)

// Not a tool's own arguments: `consent` would speak for the user.
const RESERVED = ['tool', 'tool_use_id', 'agentId', 'consent', 'requestMeta']

/** Whose cell makes a call. `literals`: what its code spells out, if it was reviewed. */
export type Caller = { agentId?: string; tally: Tally; literals?: Set<string> }

/**
 * Runs one tool call for a cell, as the agent's own: deny rules, the dialog and
 * auto mode's classifier hold. `$.tool.call` would skip all three.
 */
export async function runTool(
  $: EngineInterface,
  { tool, input }: ToolRequest,
  { agentId, tally, literals }: Caller,
  signal: AbortSignal,
): Promise<ToolReply> {
  const reserved = RESERVED.filter(key => key in input)

  if (tool === TOOL) return { error: 'a cell cannot start another cell' }
  if (tool === '@jobs')
    return {
      data: listJobs().map(({ startedAt, ...job }) => ({
        ...job,
        seconds: Math.round((Date.now() - startedAt) / 1000),
      })),
    }
  if (tool === '@stop')
    return (await stopJob($, String(input.id)))
      ? { text: `stopping ${input.id}; a message brings its output` }
      : { error: `no job ${input.id} is running` }
  if (reserved.length > 0)
    return { error: `not an argument of the tool: ${reserved.join(', ')}` }

  const startedAt = Date.now()

  tally.last = brief(tool, input)
  // Before the call: one that Esc cuts can have run, and still ends as refused.
  if (tool === 'Bash' && input.dangerouslyDisableSandbox === true) tally.unsandboxed++
  if (tally.pending++ === 0) tally.since = startedAt
  tally.peak = Math.max(tally.peak, tally.pending)

  // A hook's refusal rejects. A rule's or the user's resolves.
  const asked = { tool, input, agentId, tally, literals }
  const call = () =>
    whileAsked(asked, () => $.agent.call({ tool, input, agentId }, { signal })).catch(
      error => ({ deny: describe(error) }),
    )
  let ran = await call()

  // Once more without a verdict, never after a refusal. Nothing has run.
  if (ran.deny !== undefined && isUnjudged(ran.deny) && !signal.aborted)
    ran = await call()

  const endedAt = Date.now()

  tally.ms += endedAt - startedAt
  if (--tally.pending === 0) tally.waitedMs += endedAt - tally.since
  if (ran.deny !== undefined) {
    tally.failed++
    if (!signal.aborted) {
      tally.refused = brief(tool, input)
      tally.refusals.push({
        what: tally.refused,
        why: `${tool}: ${ran.deny.slice(0, 80)}`,
      })
    }
    return { error: await explain($, ran.deny) }
  }
  // Not a refused one: its name can be any text, and these go to the usage records.
  tally.calls[tool] = (tally.calls[tool] ?? 0) + 1

  // Of a failed command too: with check=False the code gets it as a result.
  const size = sizeOf(ran)

  tally.chars += size
  tally.charsBy[tool] = (tally.charsBy[tool] ?? 0) + size
  if (ran.isError) {
    tally.failed++
    // Code that searches such an output finds a part and takes it for all of it.
    if (
      tool === 'Bash' &&
      /^\.\.\. \[\d+ characters truncated\] \.\.\.$/m.test(ran.text ?? '')
    )
      tally.cut.add(brief(tool, input))
    return { error: withoutNotice(ran.text ?? 'the tool failed') }
  }
  if (tool === 'Edit' || tool === 'Write') {
    const path = String(input.file_path)
    const { structuredPatch = [] } = (ran.result ?? {}) as { structuredPatch?: Hunk[] }

    tally.edited.set(path, [...(tally.edited.get(path) ?? []), ...structuredPatch])
  }

  // Set when the text is only the start of a long output: the kernel reads the rest
  // from the file. Or the rest could not be saved, and the code gets the start only.
  // Claude Code's published types do not have these fields, so this file is the
  // one place that reads them.
  const { persistedOutputPath: saved, unsavedOutputNote } = (ran.result ?? {}) as {
    persistedOutputPath?: string
    unsavedOutputNote?: string
  }

  if (unsavedOutputNote) tally.cut.add(brief(tool, input))

  return { text: ran.text && withoutNotice(ran.text), data: ran.result, saved }
}
