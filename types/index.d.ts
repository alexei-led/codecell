export type Language = 'python' | 'ts'

/** What the status entry, the running row and the pane draw. */
export type View = {
  now: number
  isSandboxed: boolean
  /** The main conversation's running cell. */
  cell?: {
    id: string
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
  session: {
    code: number
    bash: number
    keptChars: number
    failed: number
    refused: number
    waitMs: number
  }
  recent: Call[]
}

/** One finished Code call. `note` names what was refused; memory only. */
export type Call = {
  at: number
  language: Language
  outcome: string
  runMs: number
  calls: number
  keptChars: number
  note?: string
}

declare module 'claude-code' {
  interface PluginState {
    'code-tool': {
      view: Shaped<View>
      /** Finished calls by tool_use_id, for the line under each result. */
      calls: Shaped<Record<string, Call>>
    }
  }
}
