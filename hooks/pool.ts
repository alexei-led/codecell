import type { EngineInterface, PluginOptions } from 'claude-code'
import type { Language } from '../types'
import {
  closeKernel,
  closeLeft,
  interrupt,
  type Kernel,
  openKernel,
  settle,
} from './kernel'

export const LANGUAGES: Language[] = ['python', 'ts']

// One kernel per language for the main loop and for each subagent.
const kernels = new Map<string, Kernel>()
// Why a kernel's variables are gone, until the model has been told.
const lostState = new Map<
  string,
  | 'restarted'
  | 'restarted in the new project folder'
  | 'reset by the user'
  | 'closed when your last turn ended'
>()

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

  if (!kernel?.isBusy || (await settle($, kernel))) return
  await drop($, key)
  lostState.set(key, 'restarted')
}

type Wanted = {
  language: Language
  agentId?: string
  sandbox: string | undefined
  reset?: boolean
}

/**
 * The interpreter that holds the caller's variables, else a new one. Rejects
 * when it does not start.
 */
export async function acquire(
  $: EngineInterface,
  options: PluginOptions,
  { language, agentId, sandbox, reset }: Wanted,
): Promise<Kernel> {
  const key = keyOf(agentId, language)

  // runCode has refused another mod's call on a busy kernel. The model's own call ends
  // what runs here: code that an abort left, or another mod's.
  await settleCell($, key)

  let kernel = kernels.get(key)
  // A /cd or a worktree moves it. The code would go on in the old folder.
  const root = await $.session.root()
  const isMoved = kernel !== undefined && kernel.root !== root

  // Or the user changed the sandbox settings since it started.
  if (kernel && (reset || isMoved || kernel.sandbox !== sandbox)) {
    await drop($, key)
    kernel = undefined
    if (!reset)
      lostState.set(key, isMoved ? 'restarted in the new project folder' : 'restarted')
  }
  if (!kernel) {
    kernel = await openKernel($, options, { language, sandbox, root, agentId })
    kernels.set(key, kernel)
  }
  return kernel
}

/** The languages whose variables a caller has. */
export const languagesOf = (agentId: string | undefined) =>
  LANGUAGES.filter(language => kernels.has(keyOf(agentId, language)))

/** Whether a cell runs in the interpreter that a call would get. */
export const isBusy = (key: string) => kernels.get(key)?.isBusy === true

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

    if (!agentId) await settleCell($, key)
    else if (kernels.has(key)) {
      await drop($, key)
      // A message can resume the subagent, which still thinks it has them.
      lostState.set(key, 'closed when your last turn ended')
    }
  }
  await closeLeft($)
}

/** The next conversation in this process starts without the last one's variables. */
export async function dropMain($: EngineInterface) {
  const keys = LANGUAGES.map(language => keyOf(undefined, language))

  await Promise.all(keys.map(key => drop($, key)))
  for (const key of keys) lostState.delete(key)
}

/** The main conversation's interpreters that hold variables and run nothing. */
export const idle = () =>
  LANGUAGES.filter(language => kernels.get(keyOf(undefined, language))?.isBusy === false)

/** The main conversation's interpreter of a language, while it is in this folder. */
export function runtimeInUse(language: Language, root: string) {
  const kernel = kernels.get(keyOf(undefined, language))

  return kernel?.root === root ? kernel.runtime : undefined
}

/** What a reload would take away, of the main conversation and of subagents. */
export function held() {
  const all = [...kernels.values()]

  return { isHeld: all.length > 0, isRunning: all.some(({ isBusy }) => isBusy) }
}

/** For the pane: stops the main conversation's running cell. */
export async function stopMain($: EngineInterface) {
  for (const language of LANGUAGES) {
    const kernel = kernels.get(keyOf(undefined, language))

    if (!kernel?.isBusy) continue
    kernel.isStoppedByUser = true
    await interrupt($, kernel)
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
