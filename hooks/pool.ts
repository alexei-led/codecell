import type { EngineInterface } from 'claude-code'
import {
  closeKernel,
  type Kernel,
  type Language,
  send,
  settle,
} from './kernel'

export const LANGUAGES: Language[] = ['python', 'ts']

// One kernel per language for the main loop and for each subagent.
export const kernels = new Map<string, Kernel>()
// Why a kernel's variables are gone, until the model has been told.
export const lostState = new Map<string, 'restarted' | 'reset by the user'>()

export const keyOf = (agentId: string | undefined, language: Language) =>
  `${agentId ?? 'main'} ${language}`

export async function drop($: EngineInterface, key: string) {
  const kernel = kernels.get(key)

  kernels.delete(key)
  if (kernel) await closeKernel($, kernel)
}

/** Stops the cell an abort left behind, if there is one. */
export async function settleCell($: EngineInterface, key: string) {
  const kernel = kernels.get(key)

  if (!kernel?.isBusy) return

  const settled = await settle($, kernel)

  if (settled === 'gone') await drop($, key)
  if (settled !== 'kept') lostState.set(key, 'restarted')
}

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
  for (const language of LANGUAGES) {
    const key = keyOf(undefined, language)

    if (!kernels.has(key) || kernels.get(key)?.isBusy) continue
    await drop($, key)
    lostState.set(key, 'reset by the user')
  }
}
