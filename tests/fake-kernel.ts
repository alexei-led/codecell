import type { AgentInfo, ChildPiece, On } from 'claude-code'
import { type Engine, mock } from 'claude-code/testing'
import { TOOL } from '../hooks/tool'

// There at run time; the engine's types, which hooks are checked against, lack it.
declare function setTimeout(done: () => void, ms: number): void

export const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

/** Waits until something is so, for work that no promise tells the end of. */
export async function until(isSo: () => boolean) {
  for (let tries = 0; !isSo() && tries < 200; tries++) await sleep(5)
}

/** An agent as `$.agent.list()` gives it, whole, so that a field of another name shows. */
export const agent = (
  id: string,
  taskStatus: AgentInfo['taskStatus'],
  kind: AgentInfo['kind'] = 'local_agent',
): AgentInfo => ({
  id,
  kind,
  taskStatus,
  status: taskStatus === 'paused' ? 'waiting' : taskStatus,
  type: 'general-purpose',
  description: 'work',
  label: 'work',
  startTime: 0,
  cwd: '/project',
  tokenCount: 0,
  tokenSamples: [],
  hasRow: false,
})

/** A kernel that makes one tool call and prints the reply it gets. */
export function fakeKernel(on: On, tool: string, input: Record<string, unknown>) {
  const sandbox = { enabled: true }
  const session = { root: '/project' }
  const call = { tool, input }
  // `fails`: the process does not start. `dies`: it exits under a cell.
  // `loses`: a cell's end takes the variables with it. `hangs`: no answer to a stop.
  // `isFull`: takes no replies. `isStuck`: the cell goes on after a reply.
  // `isAborted`: reads are cut, and so is the next close, as under an Esc.
  const process = {
    fails: false,
    dies: false,
    loses: false,
    hangs: false,
    isFull: false,
    isStuck: false,
    isAborted: false,
    closed: 0,
  }
  const opened: ('in sandbox' | 'free')[] = []
  const timeouts: number[] = []
  /** The tool's text, each time the mod registered it. */
  const registered: string[] = []
  // One per child: closing one must not end another's read.
  type Pipe = { lines: (string | undefined)[]; wake: () => void }
  const pipes = new Map<unknown, Pipe>()
  let cell = 0
  // Stands still, so that no wait for a silent kernel ends by itself.
  const clock = mock.clock(on)

  // What the engine does beneath the mod.
  on('turn.complete', () => ({ text: '' }))
  on('session.start', () => ({ cwd: '/' }))
  on('tool.register', (_, e) => {
    registered.push(e.description)
    return { value: { tool: TOOL } }
  })
  on('session.end', () => ({ sessionId: 's1' }))
  on('session.root', () => ({ value: session.root }))
  on('settings.read', () => ({ value: { sandbox: { ...sandbox } } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.open', (_, e) => {
    opened.push(e.sandbox ? 'in sandbox' : 'free')
    if (process.fails) return { deny: 'no sandbox here' }
    return { value: {} }
  })
  // The engine makes each child's token, so its pipe starts at the first use.
  const pipeOf = (token: unknown) => {
    const pipe = pipes.get(token) ?? {
      lines: [JSON.stringify({ type: 'ready' })],
      wake: () => {},
    }

    pipes.set(token, pipe)
    return pipe
  }
  const push = (token: unknown, line: string | undefined) => {
    const pipe = pipeOf(token)

    pipe.lines.push(line)
    pipe.wake()
  }
  // Both end a read that still waits.
  const exit = (_: unknown, e: { token: unknown }) => {
    push(e.token, undefined)
    return { value: undefined }
  }
  on('process.close', (_, e) => {
    if (process.isAborted) {
      process.isAborted = false
      return { deny: 'aborted' }
    }
    process.closed++
    return exit(_, e)
  })
  on('process.signal', exit)
  on('process.send', (_, e) => {
    const message = JSON.parse('text' in e ? String(e.text) : '')

    if (process.isFull && message.type === 'result') return { deny: 'too many wait' }
    if (message.type === 'exec') {
      cell = message.id
      timeouts.push(message.timeout)
      // No line: the next read finds the process gone.
      push(
        e.token,
        process.dies ? undefined : JSON.stringify({ type: 'call', id: cell, ...call }),
      )
    } else if (message.type === 'interrupt' ? !process.hangs : !process.isStuck) {
      const stopped = message.type === 'interrupt' ? 'interrupted' : undefined
      const done = JSON.stringify({
        type: 'done',
        id: cell,
        ok: !stopped,
        output: message.error ?? message.saved ?? message.text ?? 'Stopped.',
        stopped,
        lost: process.loses,
      })

      // Late, so that it goes to the latest read: after an abort, the earlier
      // one is dead, as a real aborted call's read is.
      setTimeout(() => push(e.token, done), 5)
    }
    return { value: undefined }
  })
  on('process.read', async (_, e) => {
    if (process.isAborted) return { deny: 'aborted' }

    const pipe = pipeOf(e.token)

    while (pipe.lines.length === 0) await new Promise<void>(done => (pipe.wake = done))

    const line = pipe.lines.shift()
    const piece: ChildPiece =
      line === undefined
        ? { exit: { code: 1, signal: null } }
        : { stream: 'stdout', text: `${line}\n` }

    return { value: piece }
  })

  return { sandbox, session, call, process, opened, timeouts, registered, clock }
}

/** The usage records the mod appends, as the lines it writes. */
export function usageLog(on: On) {
  const saved: string[] = []

  on('session.id', () => ({ value: 's1' }))
  on('session.turns', () => ({ value: 1 }))
  on('session.model', () => ({ value: 'm' }))
  on('process.run', (_, e) => {
    saved.push(e.init?.stdin ?? '')
    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  return saved
}

export const endTurn = ($: Engine, reason: 'answer' | 'aborted', agentId?: string) =>
  $.turn.complete({
    answer: '',
    durationMs: 1,
    isAborted: reason === 'aborted',
    turnId: 'turn1',
    reason,
    agentId,
  })

/** The model's call of the tool, through its permission check. */
export const callTool = ($: Engine, tool_use_id: string, code = 'x') =>
  $.tool.call({ tool: TOOL, tool_use_id, code } as never)

export const runCell = (
  $: Engine,
  input: {
    code?: string
    timeout?: number
    background?: boolean
    agentId?: string
  } = {},
) => $.tool.run({ tool: TOOL, tool_use_id: 't1', code: 'x', ...input })
