import type { EngineInterface, PluginOptions } from 'claude-code'
import type { Language } from '../types'
import { closeKernel, type Kernel, openKernel, send, settle } from './kernel'

const LANGUAGES: Language[] = ['python', 'ts']

// One kernel per language for the main loop and for each subagent.
const kernels = new Map<string, Kernel>()
// Why a kernel's variables are gone, until the model has been told.
const lostState = new Map<string, 'restarted' | 'reset by the user'>()

export const keyOf = (agentId: string | undefined, language: Language) =>
  `${agentId ?? 'main'} ${language}`

export async function drop($: EngineInterface, key: string) {
  const kernel = kernels.get(key)

  kernels.delete(key)
  if (kernel) await closeKernel($, kernel)
}

/** Stops the cell an abort left behind, if there is one. */
async function settleCell($: EngineInterface, key: string) {
  const kernel = kernels.get(key)

  if (!kernel?.isBusy) return

  const settled = await settle($, kernel)

  if (settled === 'gone') await drop($, key)
  if (settled !== 'kept') lostState.set(key, 'restarted')
}

type Wanted = {
  language: Language
  agentId?: string
  isSandboxed: boolean
  reset?: boolean
}

/**
 * The interpreter that holds the caller's variables, else a new one. Rejects
 * when it does not start.
 */
export async function acquire(
  $: EngineInterface,
  options: PluginOptions,
  { language, agentId, isSandboxed, reset }: Wanted,
): Promise<Kernel> {
  const key = keyOf(agentId, language)

  // Calls arrive one at a time, so a busy kernel is one an abort left behind.
  await settleCell($, key)

  let kernel = kernels.get(key)
  // Started before the user turned the sandbox on.
  const isExposed = isSandboxed && kernel?.isSandboxed === false

  if (kernel && (reset || isExposed)) {
    await drop($, key)
    kernel = undefined
    if (!reset) lostState.set(key, 'restarted')
  }
  if (!kernel) {
    kernel = await openKernel($, options, { language, isSandboxed, agentId })
    kernels.set(key, kernel)
  }
  return kernel
}

/** Why variables from earlier calls are gone. Told once. */
export function takeLost(key: string) {
  const reason = lostState.get(key)

  lostState.delete(key)
  return reason
}

/** A subagent's interpreters end with its turn. The main ones stop what an abort left. */
export async function endTurn($: EngineInterface, agentId: string | undefined) {
  for (const language of LANGUAGES) {
    const key = keyOf(agentId, language)

    if (agentId) await drop($, key)
    else await settleCell($, key)
  }
}

/** The main conversation's interpreters that hold variables and run nothing. */
export const idle = () =>
  LANGUAGES.filter(language => kernels.get(keyOf(undefined, language))?.isBusy === false)

/** For the pane: stops the main conversation's running cell. */
export async function stopMain($: EngineInterface) {
  for (const language of LANGUAGES) {
    const kernel = kernels.get(keyOf(undefined, language))

    if (!kernel?.isBusy) continue
    kernel.isStoppedByUser = true
    await send($, kernel, { type: 'interrupt' })
  }
}

/** For the pane: drops the main conversation's idle interpreters. */
export async function resetMain($: EngineInterface) {
  for (const language of idle()) {
    const key = keyOf(undefined, language)

    await drop($, key)
    lostState.set(key, 'reset by the user')
  }
}
