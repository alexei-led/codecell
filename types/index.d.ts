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
  /** How often the code called each tool. */
  tools?: Record<string, number>
  /** Names of the files that the code changed with Edit and Write. */
  edited?: string[]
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

export type Tab = 'home' | 'calls' | 'stats' | 'runtimes' | 'settings'

export type StatsView = 'overview' | 'errors' | 'savings'

/** One tool's side of a report, per call where it says a size or a time: medians. */
export type ToolStats = {
  calls: number
  ok: number
  outputChars: number
  totalMs: number
  /** Outputs over 10,000 characters. */
  big: number
}

/** What `scripts/usage.py --json` prints. */
export type Stats = {
  code: ToolStats
  bash: ToolStats
  /** Tool calls made inside Code. */
  ops: number
  returned: number
  printed: number
  kept: number
  /** The day, its Code calls and the characters they kept. */
  days: [string, number, number][]
  errors: [string, number][]
  /** A tool called from code, how often, and the characters it returned. */
  tools: [string, number, number][]
  parallelSavedMs: number
  waitMs: number
  innerFailed: number
  denied: number
  timeouts: number
  hints: number
}

export type StatsState = {
  days: number
  isLoading?: boolean
  data?: Stats
  problem?: string
}

/**
 * `callId`: the call whose code and output the pane shows. `draft`: options changed
 * in the Settings tab and not saved yet.
 */
export type PaneState = {
  tab: Tab
  statsView?: StatsView
  isHelp?: boolean
  callId?: string
  draft?: Record<string, string | number>
}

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
      stats: Shaped<StatsState>
    }
  }
}
