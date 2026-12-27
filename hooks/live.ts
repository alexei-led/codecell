import { atom, type EngineInterface, read, type Timer, update } from 'claude-code'
import type { Call, PaneState, View } from '../types'
import { listJobs } from './jobs'
import type { Language, Tally } from './kernel'
import { kernels, keyOf, LANGUAGES } from './pool'
import type { Usage } from './usage'

const SHOW_AFTER_MS = 3000
const LINGER_MS = 4000
const KEPT_CALLS = 300
const RECENT = 20
const TITLE = 60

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
const calls = atom(
  { plugin: 'codecell', key: 'calls' } as const,
  {},
  {
    shape: 'calls-2',
  },
)
const opened = atom({ plugin: 'codecell', key: 'opened' } as const, {})
const paneState = atom({ plugin: 'codecell', key: 'pane' } as const, { tab: 'now' })

// The engine reads which values a module uses off the file that declares them.
export function readView($: EngineInterface) {
  return read($, view)
}

export async function readCall($: EngineInterface, id: string) {
  const held = await read($, calls)

  return held[id]
}

export async function readOpened($: EngineInterface, id: string) {
  const held = await read($, opened)

  return held[id]
}

export async function setOpened($: EngineInterface, id: string, isOpen: boolean) {
  await update($, opened, held => ({ ...held, [id]: isOpen }))
}

export function readPane($: EngineInterface) {
  return read($, paneState)
}

// A key hook has 50 ms, too few to wait for a read.
let pane: PaneState = { tab: 'now' }

export const paneNow = () => pane

export async function setPane($: EngineInterface, shown: PaneState) {
  pane = shown
  await update($, paneState, () => shown)
}

type Running = {
  id: string
  title: string
  language: Language
  startedAt: number
  tally?: Tally
}

// The source of what `view` shows. Kept here, so that a cell with many tool
// calls does not redraw at each.
let recent: Call[] = []
let isSandboxed = true
let running: Running | undefined
let problem: View['problem']
let pinned: string | undefined
let isCollapsed = false
let active: { text: string; at: number } | undefined
let timer: Timer | undefined
let isVerbose = false

// Code and output of the recent calls. In memory only: they can hold private data.
const texts = new Map<string, { code: string; output: string }>()

export const textOf = (id: string) => texts.get(id)

export const short = (language: Language) => (language === 'python' ? 'py' : 'ts')

export function clock(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const minutes = two(Math.floor(seconds / 60) % 60)
  const hours = Math.floor(seconds / 3600)

  return `${hours ? `${hours}:` : ''}${minutes}:${two(seconds % 60)}`
}

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** The model's title, else the first line that does something. */
export function titleOf(title: string | undefined, code: string) {
  const lines = code.split('\n').map(line => line.trim())
  const first = lines.find(line => line && !/^(import|from|#|\/\/)/.test(line))

  return (title?.trim() || first || lines[0] || '').slice(0, TITLE)
}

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

/** Redraws the row by the prompt, the running card and the pane. */
export async function publish($: EngineInterface) {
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
    },
    jobs: listJobs(),
    idle: LANGUAGES.filter(language => {
      const kernel = kernels.get(keyOf(undefined, language))

      return kernel !== undefined && !kernel.isBusy
    }),
    problem,
    recent,
  }
  const text = activityOf(shown)

  if (text) active = { text, at: now }
  else if (active && now - active.at >= LINGER_MS) active = undefined
  if (!text) shown.ended = active?.text

  // The row is out of sight while the user has the band collapsed.
  const pin = isCollapsed ? problem?.text : undefined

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

/** After a load: past calls stay, what was running is gone. */
export async function restore($: EngineInterface) {
  recent = (await read($, view)).recent
  await setPane($, { tab: 'now' })
}

export async function readVerbose($: EngineInterface) {
  const rows = await $.config.list().catch(() => [])

  isVerbose = rows.find(row => row.key === 'verbose')?.value === true
}

/**
 * Whether a card opens by itself, as for Ctrl+O. With `verbose` on, every row says that
 * it is expanded, which tells nothing where a click can open it.
 */
export const isAllShown = (isExpanded: boolean | undefined, canClick: boolean) =>
  isExpanded === true && !(isVerbose && canClick)

export function setSandbox(isOn: boolean) {
  isSandboxed = isOn
}

export function setCollapsed(isBandCollapsed: boolean) {
  isCollapsed = isBandCollapsed
}

export function setRunning(cell: Running | undefined) {
  running = cell
}

export function clearProblem() {
  problem = undefined
}

const PROBLEMS: Record<string, string> = {
  denied: 'refused',
  timeout: 'timed out',
  crashed: 'crashed',
}

type Finished = {
  id: string
  jobId?: string
  title: string
  code: string
  output: string
  /** An inner call that was refused. */
  refused?: string
}

/** Keeps a finished call for its card and the pane. */
export async function keep($: EngineInterface, usage: Usage, finished: Finished) {
  const { id, jobId, title, code, output, refused } = finished
  const { outcome, innerCalls, innerChars = 0 } = usage

  if (refused) problem = { text: `refused: ${refused}`, callId: id }
  else if (PROBLEMS[outcome])
    problem = {
      text: [jobId, PROBLEMS[outcome]].filter(Boolean).join(' '),
      callId: id,
    }

  const call: Call = {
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
  }

  recent = [call, ...recent].slice(0, RECENT)
  texts.set(id, { code, output })
  for (const old of texts.keys())
    if (!recent.some(({ id }) => id === old)) texts.delete(old)
  await update($, calls, held =>
    Object.fromEntries([...Object.entries(held), [id, call]].slice(-KEPT_CALLS)),
  ).catch(() => {})
}
