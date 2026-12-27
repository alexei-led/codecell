import type { ConfigValue, EngineInterface, PluginOptions } from 'claude-code'
import { lineOf } from './text'

/**
 * The options in plugin.json, as the command, its typeahead and the pane's Settings
 * tab read them. A change here is a change to the same rows as /config.
 */
export const OPTIONS = {
  timeout: {
    about: 'seconds, for a call that names none',
    values: ['60', '120', '300', '600'],
    step: 30,
  },
  maxTimeout: {
    about: 'seconds, the most a call can ask for',
    values: ['600', '900', '1140'],
    step: 60,
  },
  backgroundTimeout: {
    about: 'seconds, for a background run',
    values: ['1800', '3600', '7200'],
    step: 600,
  },
  use: {
    about: 'how much Claude is told to use Code',
    values: ['low', 'balanced', 'high', 'max'],
  },
  steer: {
    about: 'what happens to inline code in Bash',
    values: ['auto', 'deny', 'hint', 'off'],
  },
  python: {
    about: 'Python command; auto: uv finds it',
    values: ['auto'],
  },
  bun: {
    about: 'Bun command and flags',
    values: ['default'],
  },
} as const satisfies Record<
  string,
  { about: string; values: readonly string[]; step?: number }
>

export type OptionName = keyof typeof OPTIONS

export const NAMES = Object.keys(OPTIONS) as OptionName[]

export const isOption = (name: string): name is OptionName => name in OPTIONS

/** An option with a few named values. */
export type ChoiceName = 'use' | 'steer'

export const isChoice = (name: string): name is ChoiceName =>
  name === 'use' || name === 'steer'

export const CHOICE_ABOUT: Record<ChoiceName, Record<string, string>> = {
  use: {
    low: 'only for what Bash and the other tools do badly',
    balanced: 'for loops, parsing, counts, joins and long output',
    high: 'for each step of more than one command',
    max: 'for all commands, reads and searches',
  },
  steer: {
    auto: 'low: off, balanced: hint, high and max: deny',
    deny: 'refuses inline Python and JavaScript in Bash',
    hint: 'hints when a command starts with inline code',
    off: 'leaves Bash alone',
  },
}

/** These name a program that the mod runs. */
export const isProgram = (name: OptionName) => name === 'python' || name === 'bun'

export type Values = Record<OptionName, string | number>

/** Claude Code ends a hook's work after 20 minutes, and the call with it. */
export const LONGEST = 1140

export type Manifest = { version: string; defaults: Values }

const FALLBACK: Manifest = {
  version: '',
  defaults: {
    timeout: 120,
    maxTimeout: 600,
    backgroundTimeout: 3600,
    use: 'balanced',
    steer: 'auto',
    python: '',
    bun: 'bun --no-install --no-env-file',
  },
}

/** The version and the defaults, from the manifest of the mod that runs. */
export async function readManifest($: EngineInterface): Promise<Manifest> {
  try {
    const { CLAUDE_PLUGIN_ROOT } = await $.process.hookEnv()
    const text = await $.fs.read(`${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`)
    const { version, userConfig } = JSON.parse(String(text))
    const defaults = { ...FALLBACK.defaults }

    for (const name of NAMES) defaults[name] = userConfig[name]?.default ?? ''
    return { version: String(version), defaults }
  } catch {
    return FALLBACK
  }
}

export function valuesOf(options: PluginOptions, { defaults }: Manifest): Values {
  const values = { ...defaults }

  for (const name of NAMES) {
    const value = options[name]

    if (typeof value === 'string' || typeof value === 'number') values[name] = value
  }
  return values
}

/** What `text`, as a person types it, means for an option. */
export function parse(
  name: OptionName,
  text: string,
  { defaults }: Manifest,
): string | number {
  if (text === 'default') return defaults[name]
  if (name === 'python' && text === 'auto') return ''
  if (isProgram(name) || isChoice(name)) return text.trim()
  return Number(text)
}

/** Why a value cannot be saved. Nothing when it can. */
export function problemWith(
  name: OptionName,
  value: string | number,
  values: Values,
): string | undefined {
  if (isChoice(name)) {
    const values: readonly string[] = OPTIONS[name].values

    return values.includes(String(value))
      ? undefined
      : `${name} is one of ${values.join(', ')}`
  }
  if (name === 'python') return undefined
  if (name === 'bun') return String(value).trim() ? undefined : 'bun needs a command'

  const seconds = Number(value)

  if (!Number.isInteger(seconds) || seconds <= 0)
    return `${name} is a whole number of seconds`
  if (name === 'maxTimeout' && seconds > LONGEST)
    return `maxTimeout is at most ${LONGEST}`
  // A lower one would cut calls short while `timeout` still shows the longer.
  if (name === 'maxTimeout' && seconds < Number(values.timeout))
    return `maxTimeout is at least timeout (${values.timeout}): lower that first`
  if (name === 'timeout' && seconds > Number(values.maxTimeout))
    return `timeout is at most maxTimeout (${values.maxTimeout})`
  return undefined
}

// One clean line: the engine refuses a drawing with a control character in it.
export const shown = (name: OptionName, value: ConfigValue | undefined) =>
  name === 'python' && !value ? 'auto' : lineOf(String(value))

/**
 * Writes changed options, one row at a time, after a look that each can be
 * written. Says which were, and why one was not. Claude Code then loads the mod
 * again.
 */
export async function write($: EngineInterface, changes: Partial<Values>) {
  const all = await $.config.list()
  const rows = Object.entries(changes).map(([name, value]) => ({
    name,
    value: value!,
    row: all.find(
      ({ key, provider }) =>
        key.endsWith(`.${name}`) && provider.plugin.startsWith('codecell'),
    ),
  }))
  const written: string[] = []

  for (const { name, row } of rows) {
    if (!row) return { written, why: `${name}: /config has no row for it` }
    if (row.isLocked) return { written, why: `${name}: your organization sets it` }
  }
  for (const { name, value, row } of rows) {
    const { deny } = await $.config.set({ key: row!.key, value })

    if (deny !== undefined) return { written, why: `${name}: ${deny}` }
    written.push(name)
  }
  return { written, why: undefined }
}
