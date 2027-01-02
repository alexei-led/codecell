import {
  atom,
  type EngineInterface,
  memberOf,
  read,
  type Timer,
  update,
} from 'claude-code'
import type { Call, Edit, Language, Outcome, View } from '../types'
import { type Tally, waitedMs } from './bridge'
import { listJobs } from './jobs'
import { idle } from './pool'
import { clean, clock, cut, ENDINGS, failureOf, plural, short } from './text'
import type { Usage } from './usage'
import { brief as pathOf } from './versions'

const SHOW_AFTER_MS = 3000
const LINGER_MS = 4000
const RECENT = 20

const emptyView: View = {
  now: 0,
  isSandboxed: true,
  jobs: [],
  idle: [],
  recent: [],
}

const view = atom({ plugin: 'codecell', key: 'view' } as const, emptyView, {
  shape: 'view-3',
})
// A value for each call: with one for all, each finished call would redraw every card.
const call = atom({ plugin: 'codecell', key: 'call' } as const, null, { shape: 'call-2' })

// The engine reads which values a module uses off the file that declares them.
export function readView($: EngineInterface) {
  return read($, view)
}

export function readCall($: EngineInterface, requestId: string) {
  return read($, memberOf(call, { requestId }))
}

type Running = {
  id: string
  title: string
  language: Language
  startedAt: number
  execAt: number
  limit: number
  tally?: Tally
}

// The source of what `view` shows. Kept here, so that a cell with many tool
// calls does not redraw at each.
let recent: Call[] = []
let isSandboxed = true
let running: Running | undefined
let problem: View['problem']
let pinned: string | undefined
// What is wrong with the session itself. It outlasts a problem and a /clear.
let notice: string | undefined
// Claude Code says apart that a permission dialog is open, and that the one on screen
// is for a call from code. Only both together say what code waits for.
let isPrompted = false
let asked: string | undefined
let isCollapsed = false
let active: { text: string; at: number } | undefined
let timer: Timer | undefined

/** One changed place in a file, as a unified diff. `file`: its path in the project. */
export type Change = { file: string; diff: string; lines: number }

// Code, output and changes of the recent calls. In memory only: they can hold private data.
const texts = new Map<string, { code: string; output: string; changes: Change[] }>()

// A drawing has a limit in characters, and a line of generated code can pass it alone.
const LINE_CHARS = 200

const changesOf = (root: string, tally?: Tally): Change[] =>
  [...(tally?.edited ?? [])].flatMap(([path, hunks]) =>
    hunks.map(({ oldStart, oldLines, newStart, newLines, lines }) => ({
      file: pathOf(path, root),
      diff: [
        `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
        ...lines.map(line => clean(line).slice(0, LINE_CHARS)),
      ].join('\n'),
      lines: lines.length,
    })),
  )

const editsOf = (root: string, tally?: Tally): Edit[] =>
  [...(tally?.edited ?? [])].map(([path, hunks]) => {
    const lines = hunks.flatMap(hunk => hunk.lines)

    return {
      file: pathOf(path, root),
      added: lines.filter(line => line.startsWith('+')).length,
      removed: lines.filter(line => line.startsWith('-')).length,
      // Write gives a new file no hunks.
      isNew: hunks.length === 0,
    }
  })

export const textOf = (id: string) => texts.get(id)

export const isLong = ({ now, cell }: View) =>
  cell !== undefined && now - cell.startedAt >= SHOW_AFTER_MS

/**
 * What the dialog on screen asks, while code waits for the answer: the running call,
 * where it has a tool call under way, or a job.
 */
export const waitsOf = ({ cell, jobs, waits }: View) =>
  cell?.callSince !== undefined || jobs.length > 0 ? waits : undefined

/** A long call and the background jobs, in `width` cells. Nothing for a short call. */
export function activityOf(shown: View, width = 80): string | undefined {
  const { now, cell, jobs } = shown
  const waits = waitsOf(shown)
  const [oldest] = jobs
  const age = oldest && clock(now - oldest.startedAt)
  const named = jobs.length === 1 ? oldest!.id : plural(jobs.length, 'job')

  if (waits) {
    const who =
      cell?.callSince === undefined
        ? `${named} ${age}`
        : `${short(cell.language)} ${clock(now - cell.startedAt)}`

    return `${who}  waits for you: ${waits}`
  }
  if (!cell || !isLong(shown))
    return oldest && `${named} ${age}${jobs.length === 1 ? `  ${oldest.title}` : ''}`

  const head = `${short(cell.language)} ${clock(cell.codeMs ?? 0)}/${cell.limit}s  `
  const more = oldest ? `   +${plural(jobs.length, 'job')} ${age}` : ''
  const last = cell.last ?? ''
  const room = Math.max(24, width - head.length - more.length - 3)
  const title = cut(cell.title, room - Math.min(last.length, Math.floor(room / 2)))

  return `${head}${title}${last && ` · ${cut(last, room - title.length)}`}${more}`
}

const total = (calls: Record<string, number> = {}) =>
  Object.values(calls).reduce((a, b) => a + b, 0)

/** Redraws the row by the prompt, the running card and the pane. Never throws. */
export async function publish($: EngineInterface) {
  // No drawing is worth a result of code that has run.
  await draw($).catch(() => {})
}

async function draw($: EngineInterface) {
  const now = Date.now()
  const shown: View = {
    now,
    isSandboxed,
    cell: running && {
      id: running.id,
      title: running.title,
      language: running.language,
      startedAt: running.startedAt,
      // Refused ones count here too: they are calls that the code made.
      calls: total(running.tally?.calls) + (running.tally?.refusals.length ?? 0),
      failed: running.tally?.failed,
      last: running.tally?.last,
      callSince: running.tally?.pending ? running.tally.since : undefined,
      limit: running.limit,
      codeMs: now - running.execAt - (running.tally ? waitedMs(running.tally, now) : 0),
    },
    jobs: listJobs(),
    waits: isPrompted ? asked : undefined,
    idle: idle(),
    problem,
    recent,
  }
  const text = activityOf(shown)

  if (text) active = { text, at: now }
  else if (active && now - active.at >= LINGER_MS) active = undefined
  if (!text) shown.ended = active?.text

  // The row is out of sight while the user has the band collapsed.
  const pin = notice ?? (isCollapsed ? problem?.text : undefined)

  if (pin !== pinned) $.ui.status(pin)
  pinned = pin
  await update($, view, () => shown).catch(() => {})
  if (shown.cell || shown.jobs.length > 0 || active)
    timer ??= $.clock.every(1000, () => void publish($))
  else stopClock()
}

/** An aborted call's timer is dead. The turn's end starts another. */
export function stopClock() {
  timer?.cancel()
  timer = undefined
}

/** After a load: past calls stay, what was running is gone. Returns the jobs that ran. */
export async function restore($: EngineInterface) {
  const last = await read($, view)

  recent = last.recent
  return last.jobs
}

/** Another conversation starts in this process. */
export function forget() {
  recent = []
  running = undefined
  problem = undefined
  active = undefined
  setPrompted(false)
  texts.clear()
}

export function setSandbox(isOn: boolean) {
  isSandboxed = isOn
}

export function setCollapsed(isBandCollapsed: boolean) {
  isCollapsed = isBandCollapsed
}

export function setRunning(cell: Running | undefined) {
  running = cell
  // The model went on: its last error is no longer news.
  if (cell && problem?.isPassing) problem = undefined
}

/** Whether a permission dialog is open, whoever it is for. */
export function setPrompted(isOpen: boolean) {
  isPrompted = isOpen
  if (!isOpen) asked = undefined
}

/** What the dialog on screen asks, where it is for a call from code. */
export function setAsked(what: string | undefined) {
  asked = what
}

export function setNotice(text: string | undefined) {
  notice = text
}

export function clearProblem() {
  problem = undefined
}

// The endings the user should hear of.
const PROBLEMS: Outcome[] = ['error', 'denied', 'timeout', 'crashed']

type Finished = {
  id: string
  jobId?: string
  title: string
  code: string
  output: string
  /** What the code's own tool calls came to. Missing when it did not run. */
  tally?: Tally
}

/** Keeps a finished call for its card and the pane. */
export async function keep($: EngineInterface, usage: Usage, finished: Finished) {
  const { id, jobId, title, code, output, tally } = finished
  const { outcome, innerCalls, innerChars = 0, language = 'python' } = usage
  const refused = tally?.refused
  const refusals = tally?.refusals.length ?? 0
  const thrown = outcome === 'error' ? failureOf(output, language, code).error : undefined
  const error = thrown && cut(thrown.replace(/^ToolError: /, ''), 120)

  // A subagent's code that fails is its own to mend.
  const isNews = !(outcome === 'error' && usage.isSubagent)

  if (refused || (PROBLEMS.includes(outcome) && isNews)) {
    const why = refused ? `refused: ${refused}` : (error ?? ENDINGS[outcome])

    problem = {
      text: `${[jobId, cut(title, 30)].filter(Boolean).join(' ')}: ${why}`,
      callId: id,
      isWarning: outcome === 'ok',
      isPassing: outcome === 'error' && !refused && !jobId,
    }
  }

  const root = await $.session.root().catch(() => '')
  const ended: Call = {
    id,
    jobId,
    title,
    at: Date.now(),
    language,
    outcome,
    runMs: usage.runMs ?? 0,
    calls: total(innerCalls),
    failed: Math.max(0, (tally?.failed ?? 0) - refusals),
    keptChars: innerChars,
    note: refused,
    refusals,
    error,
    tools: innerCalls,
    edited: editsOf(root, tally),
    // Without a sandbox the flag changes nothing.
    unsandboxed: usage.isSandboxed ? tally?.unsandboxed : 0,
    covered: tally?.covered,
    checked: tally?.checked,
  }

  recent = [ended, ...recent].slice(0, RECENT)
  texts.set(id, { code, output, changes: changesOf(root, tally) })
  for (const old of texts.keys())
    if (!recent.some(({ id }) => id === old)) texts.delete(old)
  await update($, memberOf(call, { requestId: id }), () => ended).catch(() => {})
}
