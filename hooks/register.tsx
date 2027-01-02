import type { EngineInterface, Register } from 'claude-code'
import { dropJobs, reportLost, setTurn } from './background'
import { drawBand } from './band'
import { steerBash } from './bash'
import { brief } from './bridge'
import { drawCall, forgetVerbose } from './card'
import { callCode, runCode, type Setup } from './code'
import { ALIAS, ARGUMENT_HINT, NAME, runCommand, suggestions } from './command'
import { listJobs } from './jobs'
import { describe, readSandbox } from './kernel'
import { readLevel } from './levels'
import { readLimits } from './limits'
import {
  clearProblem,
  forget,
  publish,
  restore,
  setAsked,
  setNotice,
  setPrompted,
  setRunning,
  setSandbox,
  stopClock,
} from './live'
import { oldNameNotice } from './notice'
import { drawPane, PANE, pressKey, restorePane, setFocused } from './pane'
import { dropMain, endTurn, languagesOf } from './pool'
import { judge } from './review'
import { findRuntimes } from './runtimes'
import { codeTool, TOOL } from './tool'
import { save } from './usage'
import { check, forgetRuntimes, setOptions } from './versions'

const reasonOf = ({ message }: { message?: string }) => message ?? 'no reason'

/**
 * Registers the tool, or again if what is here has changed: a new text empties the prompt
 * cache. Not added in a tool.list hook: auto mode's server judges no such tool.
 */
async function registerTool($: EngineInterface, setup: Setup, when: string) {
  const { options, limits } = setup
  const runtimes = await findRuntimes($, options).catch(() => '')

  if (runtimes === setup.runtimes) return
  try {
    await $.tool.register(codeTool(limits, when, runtimes))
    setup.runtimes = runtimes
    setup.isMissing = false
  } catch (error) {
    // Refused again, the tool stays as it was.
    setup.isMissing = setup.runtimes === undefined
    if (setup.isMissing)
      $.ui.toast(`Claude Code did not take the Code tool: ${describe(error)}`)
  }
}

/** What the mod hooks. Each hook's work is in the module it names. */
export const register: Register = (on, options) => {
  const limits = readLimits(options)
  const { when, steering } = readLevel(options)
  const setup: Setup = { options, limits, broken: new Set(), isInteractive: true }

  setOptions(options)

  // After a /clear or a /resume, until the tool's text is checked again.
  let isStale = false

  on('tool.list', async ($, e, next) => {
    const listed = await next(e)

    if (listed.value === undefined) return listed

    setSandbox((await readSandbox($)) !== undefined)
    await publish($)
    return listed
  })

  // The engine lets no mod run a tool under a teammate or a workflow's agent, so they
  // are left with Bash. A workflow's agent is in no list.
  on('tool.offer', { tool: TOOL }, async ($, e, next) => {
    if (!e.agentId) return next(e)

    const agents = await $.agent.list()
    const isSubagent = agents.some(
      ({ id, kind }) => id === e.agentId && kind === 'local_agent',
    )

    return isSubagent ? next(e) : { isOffered: false }
  }).catch((_, e, next) => (e.agentId ? { isOffered: false } : next(e)))

  on('tool.call', { tool: TOOL }, ($, e, next) => callCode($, e, next)).catch(
    // Without an answer here, the engine would run the call without the hook. Once the
    // code has run, its result stands.
    (_, e, next) =>
      next.called ? next(e) : { deny: `The call failed: ${reasonOf(next.error)}` },
  )

  on('tool.judge', judge)

  on('tool.run', { tool: TOOL }, ($, e, next) => runCode($, e, next, setup)).catch(
    // Else the model reads that no hook answered.
    (_, _e, next) => ({ deny: `The call failed: ${reasonOf(next.error)}` }),
  )

  on('session.start', async ($, e, next) => {
    setup.isInteractive = e.isInteractive
    // First: whatever fails below, the tool is there.
    await registerTool($, setup, when)

    const command = {
      name: NAME,
      description: 'Code pane: what runs and the last calls',
      argumentHint: ARGUMENT_HINT,
      // Stopping a cell is worth most while it runs.
      immediate: true as const,
    }

    // Another command can hold the alias, which would refuse the whole command.
    await $.command
      .register({ ...command, aliases: [ALIAS] })
      .catch(() => $.command.register(command))
    await forgetRuntimes($)
    // The pane stays open over a reload, which the change of an option makes.
    if ((await $.ui.panes().catch(() => [])).some(({ id }) => id === PANE)) void check($)
    await reportLost($, await restore($))
    await restorePane($)
    setSandbox((await readSandbox($)) !== undefined)
    setNotice(await oldNameNotice($))
    await publish($)
    return next(e)
  })

  on('command.run', { command: NAME }, ($, e) => runCommand($, e, options))

  // The words after the command, once a letter of one is typed.
  on('prompt.autocomplete', async (_, e, next) => {
    const mine = suggestions(
      e,
      listJobs().map(({ id }) => id),
    )

    if (mine.length === 0) return next(e)
    return { suggestions: [...(await next(e)).suggestions, ...mine] }
  })

  // A problem stays until the user's next prompt, not a job's message.
  on('prompt.submit', async ($, e, next) => {
    if (isStale) {
      isStale = false
      await registerTool($, setup, when)
    }
    if (['composer', 'bridge', 'sdk'].includes(e.origin.kind)) {
      clearProblem()
      await publish($)
    }
    return next(e)
  })

  // After a /clear or a /resume the process goes on with another conversation.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      forget()
      // The next one can be in another folder, and session.start does not come again.
      isStale = true
      await Promise.all([dropJobs($), dropMain($)])
    }
    return next(e)
  })

  // The summary else drops the names, and the model computes again what it still has.
  on('session.compact', (_, e, next) => {
    const languages = languagesOf(e.agentId)

    if (languages.length === 0) return next(e)

    const keep = `The Code tool's variables outlive this summary (${languages.join(', ')}). List those still of use: name, language and what each holds.`

    return next({ ...e, instructions: [e.instructions, keep].filter(Boolean).join('\n') })
  })

  on('turn.start', async (_, e, next) => {
    if (!e.agentId) setTurn('running')
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) setTurn(e.reason === 'aborted' ? 'aborted' : 'ended')
    await endTurn($, e.agentId)
    if (!e.agentId) {
      // What an aborted call left: its row, and a clock that no longer runs.
      setRunning(undefined)
      stopClock()
      await publish($)
    }
    await save($)
    return next(e)
  })

  on('ui.render', { component: 'ToolUse' }, ($, e, next) =>
    e.props.tool === TOOL ? drawCall($, e) : next(e),
  )

  // The card holds the output too.
  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    const { Box } = $.ui.resolve(e)

    return e.props.tool === TOOL ? <Box /> : next(e)
  })

  on(
    'ui.render',
    { component: 'AbovePrompt' },
    async ($, e, next) => (await drawBand($, e)) ?? next(e),
  )

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => drawPane($, e))

  // The permission dialog stays as it is. A drawing writes no state: the clock of the
  // running call shows what this notes.
  on('ui.render', { component: 'Ask' }, (_, e, next) => {
    const { plugin, tool, input } = e.props

    // The name can come with its marketplace.
    const isOurs = plugin?.split('@')[0] === NAME

    setAsked(isOurs ? brief(tool, Object(input)) : undefined)
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    setPrompted(e.waitingFor === 'permission prompt')
    await publish($)
    return next(e)
  })

  on('ui.focus', { requestId: PANE }, (_, e, next) => {
    setFocused(e.element)
    return next(e)
  })

  on('ui.key', { component: 'Pane', requestId: PANE }, ($, e, next) =>
    e.ctrl || e.meta || !pressKey($, e.key) ? next(e) : {},
  )

  on('config.set', { key: 'verbose' }, async (_, e, next) => {
    const set = await next(e)

    forgetVerbose()
    return set
  })

  on('tool.call', { tool: 'Bash' }, ($, e, next) => steerBash($, e, next, setup))

  if (!steering) return

  on('prompt.compose', async (_, e, next) => {
    const { sections } = await next(e)

    // A deny rule or `--tools` can hold it back.
    if (!e.tools.includes(TOOL)) return { sections }
    return {
      sections: [
        ...sections,
        { id: 'codecell:when-to-use', text: steering.prompt, scope: 'session' },
      ],
    }
  })

  on('tool.describe', { tool: 'Bash' }, async (_, e, next) => {
    const described = await next(e)

    return {
      ...described,
      description: `${steering.note}\n\n${described.description}`,
    }
  })
}
