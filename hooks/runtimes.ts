import type { EngineInterface, PluginOptions } from 'claude-code'

// A version command answers at once. A slow one must not hold the tool list.
const PROBE_MS = 5000

const words = (command: unknown) =>
  String(command ?? '')
    .split(/\s+/)
    .filter(Boolean)

/** The first line a command prints, or undefined when it does not run. */
async function says($: EngineInterface, argv: string[]) {
  // From `/`: a command started in the project could run the project's files.
  const ran = await $.process
    .run(argv, { cwd: '/', timeoutMs: PROBE_MS })
    .catch(() => undefined)

  return ran?.exitCode === 0 ? ran.stdout.trim().split('\n')[0] : undefined
}

/** What each language runs on here, for the tool's text. */
export async function findRuntimes($: EngineInterface, options: PluginOptions) {
  const { CLAUDE_PLUGIN_ROOT } = await $.process.hookEnv()
  const script = `${CLAUDE_PLUGIN_ROOT}/kernel/runtimes.sh`
  const python = words(options.python)
  const bun = words(options.bun)
  const [py, ts] = await Promise.all([
    says(
      $,
      python.length > 0
        ? [...python, '--version']
        : ['sh', script, await $.session.root()],
    ),
    says($, [...(bun.length > 0 ? bun : ['bun']), '--version']),
  ])
  const missing = 'did not answer a version check'

  return `Available here: python ${py ? `is ${py}` : missing}; ts ${ts ? `is Bun ${ts}` : missing}.`
}
