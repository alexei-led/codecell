import type { EngineInterface } from 'claude-code'
import type { Language, View } from '../types'
import { interrupt, type Kernel } from './kernel'

export type Job = {
  id: string
  /** The tool_use_id of the call that started it. */
  callId: string
  title: string
  kernel: Kernel
  /** The subagent that started it. */
  agentId?: string
  language: Language
  code: string
  startedAt: number
}

const running = new Map<string, Job>()
let started = 0

export function addJob(job: Omit<Job, 'id'>): Job {
  const added = { ...job, id: `job${++started}` }

  running.set(added.id, added)
  return added
}

export const removeJob = (job: Job) => running.delete(job.id)

/** Takes all jobs off the list. */
export function takeJobs() {
  const jobs = [...running.values()]

  running.clear()
  return jobs
}

export const listJobs = (): View['jobs'] =>
  [...running.values()].map(({ id, title, kernel, language, startedAt }) => ({
    id,
    language,
    startedAt,
    title,
    output: kernel.output,
  }))

/** Interrupts a job. False when none has that id. */
export async function stopJob($: EngineInterface, id: string, isStoppedByUser = false) {
  const job = running.get(id)

  if (!job) return false
  job.kernel.isStoppedByUser = isStoppedByUser
  await interrupt($, job.kernel)
  return true
}
