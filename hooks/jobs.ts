import type { EngineInterface } from 'claude-code'
import { type Kernel, type Language, send } from './kernel'

export type Job = {
  id: string
  kernel: Kernel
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

export const listJobs = () =>
  [...running.values()].map(({ id, kernel, language, code, startedAt }) => ({
    id,
    language,
    seconds: Math.round((Date.now() - startedAt) / 1000),
    output: kernel.output,
    code: code.length > 200 ? `${code.slice(0, 200)}…` : code,
  }))

/** Interrupts a job. Its message still comes, with the output so far. */
export async function stopJob($: EngineInterface, id: unknown) {
  const job = running.get(String(id))

  if (!job) return undefined
  await send($, job.kernel, { type: 'interrupt' })
  return `stopping ${job.id}; a message brings its output`
}
