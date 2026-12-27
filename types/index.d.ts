export type Language = 'python' | 'ts'

/** How a call ended. `denied`: the permission check refused it. `crashed`: the interpreter died. */
export type Outcome = 'ok' | 'error' | 'timeout' | 'interrupted' | 'denied' | 'crashed'

/** What the row by the prompt, the running card and the pane draw. */
export type View = {
  now: number
  isSandboxed: boolean
  /** The main conversation's running cell. */
  cell?: {
    id: string
    title: string
    language: Language
    startedAt: number
    calls: number
    last?: string
  }
  jobs: {
    id: string
    language: Language
    startedAt: number
    title: string
    output?: string
  }[]
  /** Interpreters that hold variables. */
  idle: Language[]
  /** A refusal, crash or time limit, until the user's next prompt. */
  problem?: { text: string; callId: string }
  /** What just ended. Shown for a moment, so that the prompt does not jump. */
  ended?: string
  /** Newest first. */
  recent: Call[]
}

/** One finished Code call. `id` is its tool_use_id; `note` names what was refused. */
export type Call = {
  id: string
  jobId?: string
  title: string
  at: number
  language: Language
  outcome: Outcome
  runMs: number
  calls: number
  keptChars: number
  note?: string
}

export type Tab = 'now' | 'calls' | 'setup'

/** `callId`: the call whose code and output the pane shows. */
export type PaneState = { tab: Tab; isHelp?: boolean; callId?: string }

declare module 'claude-code' {
  interface PluginState {
    codecell: {
      view: Shaped<View>
      /** A finished call by tool_use_id, for the facts in its card. */
      call: StateFamily<Shaped<Call | null>>
      /** Whether the user opened or closed a card, by tool_use_id. */
      opened: StateFamily<boolean | null>
      pane: PaneState
    }
  }
}
