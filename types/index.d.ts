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
    /** The tool calls its code made, and how many failed or were refused. */
    calls: number
    failed?: number
    last?: string
    /** Since when its code has waited on a tool. Absent while it waits on none. */
    callSince?: number
    /** Its time limit in seconds. */
    limit?: number
    /** How long its code has run: the time the limit counts. */
    codeMs?: number
  }
  jobs: {
    id: string
    language: Language
    startedAt: number
    title: string
    output?: string
  }[]
  /** The call that a permission dialog on screen asks about, for a call from code. */
  waits?: string
  /** Interpreters that hold variables. */
  idle: Language[]
  /**
   * A failure or refusal, until the user's next prompt. `isPassing`: an error of the
   * code, which the next call ends too.
   */
  problem?: { text: string; callId: string; isWarning?: boolean; isPassing?: boolean }
  /** What just ended. Shown for a moment, so that the prompt does not jump. */
  ended?: string
  /** Newest first. */
  recent: Call[]
}

/** A file that code changed with Edit or Write, by its path from the project folder. */
export type Edit = { file: string; added: number; removed: number; isNew: boolean }

/** One finished Code call. `id` is its tool_use_id. */
export type Call = {
  id: string
  jobId?: string
  title: string
  at: number
  language: Language
  outcome: Outcome
  runMs: number
  /** The tool calls that ran, and how many of them failed. */
  calls: number
  failed?: number
  keptChars: number
  /** The last refused call, and how many were refused. */
  note?: string
  refusals?: number
  /** The line of the error that ended the code. */
  error?: string
  /** How often the code called each tool. */
  tools?: Record<string, number>
  edited?: Edit[]
  /** How many commands of the code asked to run outside the sandbox. */
  unsandboxed?: number
  /** In auto mode: calls that the review of the code covered, and that had their own. */
  covered?: number
  checked?: number
}

/** What the machine has, for the pane and `/codecell runtimes`. */
export type Runtimes = {
  isChecked: boolean
  claude?: string
  /** Null: not found. Undefined: not checked. The same for `bun`. */
  uv?: string | null
  bun?: string | null
  /** A `bun` command of the user's own, which the check does not run. */
  ownBun?: string
  python?: { version?: string; from?: string; path?: string }
}

/** `callId`: the call whose code and output the pane shows. Without it, the list. */
export type PaneState = { callId?: string }

declare module 'claude-code' {
  interface PluginState {
    codecell: {
      view: Shaped<View>
      /** A finished call by tool_use_id, for the facts in its card. */
      call: StateFamily<Shaped<Call | null>>
      /** Whether the user opened or closed a card, by tool_use_id. */
      opened: StateFamily<boolean | null>
      pane: Shaped<PaneState>
      runtimes: Shaped<Runtimes>
    }
  }
}
