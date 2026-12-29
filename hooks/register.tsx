import type { Register } from 'claude-code'
import { autoModeNotice } from './automode'
import { dropJobs, reportLost, setTurn } from './background'
import { drawBand } from './band'
import { steerBash } from './bash'
import { drawCall, readVerbose } from './card'
import { callCode, runCode, type Setup } from './code'
import { ALIAS, ARGUMENT_HINT, NAME, runCommand, suggestions } from './command'
import { listJobs } from './jobs'
import { readSandbox } from './kernel'
import { readLevel } from './levels'
import { readLimits } from './limits'
import {
  clearProblem,
  forget,
  publish,
  restore,
  setNotice,
  setRunning,
  setSandbox,
  stopClock,
} from './live'
import { drawPane, PANE, pressKey, restorePane, setFocused } from './pane'
import { dropMain, endTurn } from './pool'
import { findRuntimes } from './runtimes'
import { codeTool, TOOL } from './tool'
import { save } from './usage'
import { check, forgetRuntimes, setOptions } from './versions'

/** What the mod hooks. Each hook's work is in the module it names. */
export const register: Register = (on, options) => {
  const limits = readLimits(options)
  const { when, steering } = readLevel(options)
  const setup: Setup = { options, limits, broken: new Set(), isInteractive: true }

  setOptions(options)

  // Looked up once for a conversation: a tool text that changes empties the prompt cache.
  let runtimes: Promise<string> | undefined

  // Added to the list rather than registered, so its name has no mcp__ prefix.
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)

    if (listed.value === undefined) return listed

    setSandbox((await readSandbox($)) !== undefined)
    await publish($)
    // A hook that throws is skipped, and the tool would be gone.
    runtimes ??= findRuntimes($, options).catch(() => '')
    return { value: [...listed.value, codeTool(limits, when, await runtimes)] }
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
    // Without an answer here, the engine would run the call without the hook.
    (_, _e, next) => ({ deny: `The call failed: ${next.error.message ?? 'no reason'}` }),
  )

  on('tool.run', { tool: TOOL }, ($, e, next) => runCode($, e, next, setup))

  on('session.start', async ($, e, next) => {
    const command = {
      name: NAME,
      description: 'Code pane: what runs, versions and options',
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
    setup.isInteractive = e.isInteractive
    await reportLost($, await restore($))
    await restorePane($, options)
    await readVerbose($)
    setSandbox((await readSandbox($)) !== undefined)
    setNotice(await autoModeNotice($))
    await publish($)
    return next(e)
  })

  on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
    const set = await next(e)

    setNotice(await autoModeNotice($, String(e.value)))
    await publish($)
    return set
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
      runtimes = undefined
      await Promise.all([dropJobs($), dropMain($)])
    }
    return next(e)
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

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) =>
    drawPane($, e, options, limits),
  )

  on('ui.focus', { requestId: PANE }, (_, e, next) => {
    setFocused(e.element)
    return next(e)
  })

  on('ui.key', { component: 'Pane', requestId: PANE }, ($, e, next) =>
    e.ctrl || e.meta || !pressKey($, e.key) ? next(e) : {},
  )

  on('config.set', { key: 'verbose' }, async ($, e, next) => {
    const set = await next(e)

    await readVerbose($)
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
