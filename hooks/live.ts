import {
  atom,
  type EngineInterface,
  memberOf,
  read,
  type Timer,
  update,
} from 'claude-code'
import type { Call, Language, Outcome, View } from '../types'
import { type Tally, waitedMs } from './bridge'
import { listJobs } from './jobs'
import { idle } from './pool'
import { clean, clock, ENDINGS, lineOf, plural, short } from './text'
import type { Usage } from './usage'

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
  shape: 'view-2',
})
// A value for each call: with one for all, each finished call would redraw every card.
const call = atom({ plugin: 'codecell', key: 'call' } as const, null, { shape: 'call-1' })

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
let isCollapsed = false
let active: { text: string; at: number } | undefined
let timer: Timer | undefined

/** One changed place in a file, as a unified diff. `file`: its path in the project. */
export type Change = { file: string; diff: string; lines: number }

// Code, output and changes of the recent calls. In memory only: they can hold private data.
const texts = new Map<string, { code: string; output: string; changes: Change[] }>()

const nameOf = (path: string) => lineOf(path.split('/').at(-1) ?? '')

// A drawing has a limit in characters, and a line of generated code can pass it alone.
const LINE_CHARS = 200

const changesOf = (root: string, tally?: Tally): Change[] =>
  [...(tally?.edited ?? [])].flatMap(([path, hunks]) =>
    hunks.map(({ oldStart, oldLines, newStart, newLines, lines }) => ({
      file: lineOf(path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path),
      diff: [
        `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
        ...lines.map(line => clean(line).slice(0, LINE_CHARS)),
      ].join('\n'),
      lines: lines.length,
    })),
  )

export const textOf = (id: string) => texts.get(id)

export const isLong = ({ now, cell }: View) =>
  cell !== undefined && now - cell.startedAt >= SHOW_AFTER_MS

/** A long call and the background jobs. Nothing for a short call. */
export function activityOf(shown: View): string | undefined {
  const { now, cell, jobs } = shown
  const [oldest] = jobs
  const parts = [
    cell &&
      isLong(shown) &&
      [
        `${short(cell.language)} ${clock(now - cell.startedAt)}`,
        cell.calls > 0 && plural(cell.calls, 'call'),
      ]
        .filter(Boolean)
        .join(' · '),
    oldest && `${plural(jobs.length, 'job')} ${clock(now - oldest.startedAt)}`,
  ].filter(Boolean)

  return parts.length > 0 ? parts.join('  ') : undefined
}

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
      calls: Object.values(running.tally?.calls ?? {}).reduce((a, b) => a + b, 0),
      last: running.tally?.last,
      limit: running.limit,
      codeMs: now - running.execAt - (running.tally ? waitedMs(running.tally, now) : 0),
    },
    jobs: listJobs(),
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
}

export function setNotice(text: string | undefined) {
  notice = text
}

export function clearProblem() {
  problem = undefined
}

// The endings the user should hear of.
const PROBLEMS: Outcome[] = ['denied', 'timeout', 'crashed']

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
  const { outcome, innerCalls, innerChars = 0 } = usage
  const refused = tally?.refused

  if (refused) problem = { text: `refused: ${refused}`, callId: id }
  else if (PROBLEMS.includes(outcome))
    problem = {
      text: [jobId, ENDINGS[outcome]].filter(Boolean).join(' '),
      callId: id,
    }

  const ended: Call = {
    id,
    jobId,
    title,
    at: Date.now(),
    language: usage.language ?? 'python',
    outcome,
    runMs: usage.runMs ?? 0,
    calls: Object.values(innerCalls ?? {}).reduce((a, b) => a + b, 0),
    keptChars: innerChars,
    note: refused,
    tools: innerCalls,
    edited: [...(tally?.edited.keys() ?? [])].map(nameOf),
    // Without a sandbox the flag changes nothing.
    unsandboxed: usage.isSandboxed ? tally?.unsandboxed : 0,
    covered: tally?.covered,
    checked: tally?.checked,
  }

  recent = [ended, ...recent].slice(0, RECENT)
  const root = await $.session.root().catch(() => '')

  texts.set(id, { code, output, changes: changesOf(root, tally) })
  for (const old of texts.keys())
    if (!recent.some(({ id }) => id === old)) texts.delete(old)
  await update($, memberOf(call, { requestId: id }), () => ended).catch(() => {})
}
