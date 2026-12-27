import { atom, type EngineInterface, read, type Timer, update } from 'claude-code'
import type { Call, View } from '../types'
import { listJobs } from './jobs'
import type { Language, Tally } from './kernel'
import { kernels, keyOf, LANGUAGES } from './pool'
import type { Usage } from './usage'

const SHOW_AFTER_MS = 3000
// Drawn again each second, so a line that outlives its call goes soon.
const ACTIVITY_MS = 3000
const KEPT_CALLS = 300
const RECENT = 6

const emptyView: View = {
  now: 0,
  isSandboxed: true,
  jobs: [],
  idle: [],
  session: { code: 0, bash: 0, keptChars: 0, failed: 0, refused: 0, waitMs: 0 },
  recent: [],
}

const view = atom({ plugin: 'code-tool', key: 'view' } as const, emptyView, {
  shape: 'view-1',
})
const calls = atom(
  { plugin: 'code-tool', key: 'calls' } as const,
  {},
  {
    shape: 'calls-1',
  },
)

// The engine reads which values a module uses off the file that declares them.
export function readView($: EngineInterface) {
  return read($, view)
}

export async function readCall($: EngineInterface, id: string) {
  const held = await read($, calls)

  return held[id]
}

type Running = { id: string; language: Language; startedAt: number; tally?: Tally }

// The source of what `view` shows. Kept here, so that a cell with many tool
// calls does not redraw at each.
let session = emptyView.session
let recent: Call[] = []
let isSandboxed = true
let running: Running | undefined
let alert: string | undefined
let shownAlert: string | undefined
let shownActivity: string | undefined
let timer: Timer | undefined

export const short = (language: Language) => (language === 'ts' ? 'ts' : 'py')

export const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const minutes = two(Math.floor(seconds / 60) % 60)
  const hours = Math.floor(seconds / 3600)

  return `${hours ? `${hours}:` : ''}${minutes}:${two(seconds % 60)}`
}

export const isLong = ({ now, cell }: View) =>
  cell !== undefined && now - cell.startedAt >= SHOW_AFTER_MS

/** A long call and the background jobs. Nothing for a short call. */
export function activityOf(shown: View): string | undefined {
  const { now, cell, jobs } = shown
  const [oldest] = jobs
  const parts = [
    cell && isLong(shown) && `${short(cell.language)} ${clock(now - cell.startedAt)}`,
    oldest &&
      `${jobs.length} job${jobs.length > 1 ? 's' : ''} ${clock(now - oldest.startedAt)}`,
  ].filter(Boolean)

  return parts.length > 0 ? `code: ${parts.join(' · ')}` : undefined
}

/** Redraws the lines by the prompt, the running row and the pane. */
export async function publish($: EngineInterface) {
  const now = Date.now()
  const shown: View = {
    now,
    isSandboxed,
    cell: running && {
      id: running.id,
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
    session,
    recent,
  }
  const activity = activityOf(shown)

  // Claude Code draws a pinned status with a warning sign: for problems only.
  if (alert !== shownAlert) $.ui.status(alert)
  shownAlert = alert
  if (activity ?? shownActivity)
    $.ui.toast(activity, { place: 'bar', key: 'activity', timeoutMs: ACTIVITY_MS })
  shownActivity = activity
  await update($, view, () => shown).catch(() => {})

  const isActive = shown.cell !== undefined || shown.jobs.length > 0

  if (isActive) timer ??= $.clock.every(1000, () => void publish($))
  else stopClock()
}

/** An aborted call's timer is dead. The turn's end starts another. */
export function stopClock() {
  timer?.cancel()
  timer = undefined
}

/** After a load: the session's numbers stay, what was running is gone. */
export async function restore($: EngineInterface) {
  const held = await read($, view)

  session = held.session
  recent = held.recent
}

export function setSandbox(isOn: boolean) {
  isSandboxed = isOn
}

export function setRunning(cell: Running | undefined) {
  running = cell
}

export function clearAlert() {
  alert = undefined
}

const ALERTS: Record<string, string> = {
  denied: 'refused',
  timeout: 'timed out',
  crashed: 'crashed',
}

/** Counts a finished call. `refused` names an inner call that was refused. */
export function count(usage: Usage, refused?: string, jobId?: string): Call | undefined {
  const { tool, outcome, innerCalls, innerChars = 0, waitMs = 0 } = usage
  const isRefused = outcome === 'denied' || refused !== undefined

  if (tool === 'Bash') {
    session = { ...session, bash: session.bash + 1 }
    return undefined
  }
  session = {
    ...session,
    code: session.code + 1,
    keptChars: session.keptChars + innerChars,
    failed: session.failed + Number(['error', 'timeout', 'crashed'].includes(outcome)),
    refused: session.refused + Number(isRefused),
    waitMs: session.waitMs + waitMs,
  }
  if (refused) alert = `refused: ${refused}`
  else if (ALERTS[outcome]) alert = [jobId, ALERTS[outcome]].filter(Boolean).join(' ')

  const call: Call = {
    at: Date.now(),
    language: usage.language ?? 'python',
    outcome,
    runMs: usage.runMs ?? 0,
    calls: Object.values(innerCalls ?? {}).reduce((a, b) => a + b, 0),
    keptChars: innerChars,
    note: refused,
  }

  recent = [call, ...recent].slice(0, RECENT)
  return call
}

/** Keeps a call's facts for the line under its result. */
export async function keep($: EngineInterface, id: string, call: Call) {
  await update($, calls, held =>
    Object.fromEntries([...Object.entries(held), [id, call]].slice(-KEPT_CALLS)),
  ).catch(() => {})
}
