import type { EngineInterface, PluginOptions } from 'claude-code'

const LOOKUP_MS = 5000

// `command -v` and `[` run no program, so both are asked in the project, where the
// interpreter starts and finds what they find.
const FIND = 'command -v "$1" >/dev/null'
// What kernel/python.sh can start.
const FIND_PYTHON =
  'command -v python3 >/dev/null || command -v uv >/dev/null || [ -x "$VIRTUAL_ENV/bin/python" ] || [ -x .venv/bin/python ]'

/** Which interpreters are here, for the tool's text. No versions: to learn one runs it. */
export async function findRuntimes($: EngineInterface, options: PluginOptions) {
  const root = await $.session.root()
  const first = (option: unknown) =>
    String(option ?? '')
      .trim()
      .split(/\s+/)[0]
  /** Undefined when the lookup itself failed, which says nothing about the program. */
  const isHere = (script: string, name = '') =>
    $.process
      // Not `sh`: a PATH that points into the project must not choose it.
      .run(['/bin/sh', '-c', script, 'sh', name], { cwd: root, timeoutMs: LOOKUP_MS })
      .then(ran => ran.exitCode === 0)
      .catch(() => undefined)
  const python = first(options.python)
  const [py, ts] = await Promise.all([
    python ? isHere(FIND, python) : isHere(FIND_PYTHON),
    isHere(FIND, first(options.bun) || 'bun'),
  ])
  const names = (found: boolean) =>
    [py === found && 'python', ts === found && 'ts (Bun)'].filter(Boolean).join(', ')

  return [
    names(true) && `Available here: ${names(true)}.`,
    names(false) && `Not found here: ${names(false)}.`,
  ]
    .filter(Boolean)
    .join(' ')
}
