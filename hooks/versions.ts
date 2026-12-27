import { atom, type EngineInterface, type PluginOptions, read, update } from 'claude-code'
import type { Language, Runtimes } from '../types'
import { type Manifest, readManifest } from './options'
import { runtimeInUse } from './pool'
import { lineOf } from './text'

const runtimes = atom(
  { plugin: 'codecell', key: 'runtimes' } as const,
  { isChecked: false },
  { shape: 'runtimes-1' },
)

export function readRuntimes($: EngineInterface) {
  return read($, runtimes)
}

let manifest: Manifest | undefined
let options: PluginOptions = {}

export function setOptions(loaded: PluginOptions) {
  options = loaded
}

/** The manifest, read once. Writes no state, so that a drawing can ask. */
export async function getManifest($: EngineInterface) {
  manifest ??= await readManifest($)
  return manifest
}

/** At each load: what the machine has is checked again when the user looks. */
export async function forgetRuntimes($: EngineInterface) {
  manifest = undefined
  await update($, runtimes, () => ({ isChecked: false }))
}

// No other characters: this can come from a file of the project, and is drawn.
const VERSION = /\d+\.\d+[0-9A-Za-z.+-]*/

/**
 * The lines of probe.sh, by their first word: a version, `skipped`, or empty when
 * the program gave none.
 */
export function parseProbe(output: string) {
  const found: Record<string, string> = {}

  for (const line of output.split('\n')) {
    const [name = '', ...rest] = line.split(' ')
    const said = rest.join(' ')

    if (name) found[name] = said === 'skipped' ? said : (VERSION.exec(said)?.[0] ?? '')
  }
  return found
}

let checking: Promise<Runtimes> | undefined

async function probe($: EngineInterface): Promise<Runtimes> {
  const [{ CLAUDE_PLUGIN_ROOT }, root, claude] = await Promise.all([
    $.process.hookEnv(),
    $.session.root(),
    $.session.version().then(
      ({ version }) => version,
      () => undefined,
    ),
  ])
  // A command of the user's own is not run here: its version shows after a call.
  const usual = (await getManifest($)).defaults.bun
  const bun = String(options.bun || usual)
  const ownBun = bun === usual ? undefined : bun
  const ran = await $.process
    .run(
      // Not `sh`: a PATH that points into the project must not choose it.
      [
        '/bin/sh',
        `${CLAUDE_PLUGIN_ROOT}/kernel/probe.sh`,
        root,
        ...(ownBun ? [] : ['bun']),
      ],
      { timeoutMs: 10_000 },
    )
    .catch(() => undefined)
  const found = parseProbe(ran?.stdout ?? '')
  const isRun = ran?.exitCode === 0
  const own = String(options.python || '')
  const python = own
    ? { from: 'python option', path: own }
    : found.venv !== undefined
      ? { version: found.venv, from: 'virtual environment' }
      : found.pin !== undefined
        ? { version: found.pin, from: '.python-version' }
        : {
            version: found.python3 === 'skipped' ? undefined : found.python3,
            from: 'python3 on PATH',
          }

  return {
    isChecked: true,
    claude,
    uv: isRun ? (found.uv ?? null) : undefined,
    bun: isRun && !ownBun ? (found.bun ?? null) : undefined,
    ownBun,
    python,
  }
}

/** Checks what the machine has, and redraws what shows it. */
export function check($: EngineInterface) {
  checking ??= probe($)
    // Without an answer the pane says so, and asks again only when told to.
    .catch((): Runtimes => ({ isChecked: true }))
    .then(async found => {
      await update($, runtimes, () => found).catch(() => {})
      return found
    })
    .finally(() => {
      checking = undefined
    })
  return checking
}

/**
 * What to show for a language: what its interpreter says while it holds variables
 * of this folder, else what the check found.
 */
export function runtimeOf(language: Language, found: Runtimes, root: string) {
  const inUse = runtimeInUse(language, root)

  if (inUse) return { ...inUse, isStarted: true, isMissing: false, from: undefined }
  if (language === 'python')
    return { ...found.python, isStarted: false, isMissing: false }
  return {
    version: found.bun && found.bun !== 'skipped' ? found.bun : undefined,
    isMissing: found.bun === null,
    isStarted: false,
    path: undefined,
    from: found.ownBun ? 'bun option' : undefined,
  }
}

/** A path in a few words: from the project folder where it is in it, else from `~`. */
export const brief = (path: string, root: string) =>
  lineOf(
    path.startsWith(`${root}/`)
      ? path.slice(root.length + 1)
      : path.replace(/^\/(Users|home)\/[^/]+/, '~'),
  )

export type Row = {
  /** `unknown`: not confirmed, so the note says why. */
  state: 'ok' | 'bad' | 'unknown'
  name: string
  version: string
  note: string
  /** What the user can run or do about a missing one. */
  fix?: string
}

/** A tool by what the check says: see `parseProbe`. Null: not found. */
function toolRow(name: string, found: string | null | undefined, fix: string): Row {
  const unknown = (note: string): Row => ({ state: 'unknown', name, version: '', note })

  if (found === null) return { state: 'bad', name, version: '', note: 'not found', fix }
  if (found === undefined) return unknown('not checked')
  if (found === 'skipped') return unknown('inside the project: not run')
  if (found === '') return unknown('gave no version')
  return { state: 'ok', name, version: found, note: '' }
}

/** The runtimes and tools as rows, for the pane and the command. */
export function rowsOf(found: Runtimes, root: string): Row[] {
  const python = runtimeOf('python', found, root)
  const ts = runtimeOf('ts', found, root)
  // uv can choose another Python than the pin or the PATH says.
  const isSure = python.isStarted || python.from === 'virtual environment'
  const where = python.isStarted
    ? brief(python.path ?? '', root)
    : python.from === 'python option'
      ? `${brief(python.path ?? '', root)}, shows after a call`
      : python.version
        ? `${python.from}${isSure ? '' : ', until a call'}`
        : 'shows after a call'
  const bun: Row = ts.isStarted
    ? {
        state: 'ok',
        name: 'Bun',
        version: ts.version!,
        note: 'TypeScript, JavaScript',
      }
    : found.ownBun
      ? {
          state: 'unknown',
          name: 'Bun',
          version: '',
          note: 'bun option, shows after a call',
        }
      : toolRow('Bun', found.bun, 'brew install oven-sh/bun/bun, or set bun')

  return [
    {
      state: isSure && python.version ? 'ok' : 'unknown',
      name: 'Python',
      version: python.version ?? '',
      note: where,
    },
    bun,
    toolRow('uv', found.uv, 'brew install uv'),
    toolRow('Claude Code', found.claude, 'claude update'),
  ]
}
