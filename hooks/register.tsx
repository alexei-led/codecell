import type { Register } from 'claude-code'
import { dropJobs, reportLost, setTurn } from './background'
import { drawBand } from './band'
import { steerBash } from './bash'
import { drawCall, readVerbose } from './card'
import { callCode, runCode, type Setup } from './code'
import { readSandbox } from './kernel'
import { readLimits } from './limits'
import {
  clearProblem,
  forget,
  publish,
  restore,
  setRunning,
  setSandbox,
  stopClock,
} from './live'
import { drawPane, openPane, PANE, pressKey, setFocused, setPane } from './pane'
import { dropMain, endTurn } from './pool'
import { findRuntimes } from './runtimes'
import { BASH_NOTE, PROMPT } from './steer'
import { codeTool, TOOL } from './tool'
import { save } from './usage'

/** What the mod hooks. Each hook's work is in the module it names. */
export const register: Register = (on, options) => {
  const limits = readLimits(options)
  const setup: Setup = { options, limits, broken: new Set(), isInteractive: true }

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
    return { value: [...listed.value, codeTool(limits, await runtimes)] }
  })

  on('tool.call', { tool: TOOL }, ($, e, next) => callCode($, e, next)).catch(
    // Without an answer here, the engine would run the call without the hook.
    (_, _e, next) => ({ deny: `The call failed: ${next.error.message ?? 'no reason'}` }),
  )

  on('tool.run', { tool: TOOL }, ($, e, next) => runCode($, e, next, setup))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'codecell',
      description: 'Show running code, background jobs and past calls',
      // Stopping a cell is worth most while it runs.
      immediate: true,
    })
    setup.isInteractive = e.isInteractive
    await reportLost($, await restore($))
    await setPane($, { tab: 'now' })
    await readVerbose($)
    setSandbox((await readSandbox($)) !== undefined)
    await publish($)
    return next(e)
  })

  on('command.run', { command: 'codecell' }, async $ => {
    const { isPlaced } = await openPane($)

    return { text: isPlaced ? 'Code pane opened.' : 'The Code pane has no room here.' }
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

  if (options.steer === 'off') return

  on('prompt.compose', async (_, e, next) => {
    const { sections } = await next(e)

    // A deny rule or `--tools` can hold it back.
    if (!e.tools.includes(TOOL)) return { sections }
    return {
      sections: [
        ...sections,
        { id: 'codecell:prefer-code', text: PROMPT, scope: 'session' },
      ],
    }
  })

  on('tool.describe', { tool: 'Bash' }, async (_, e, next) => {
    const described = await next(e)

    return {
      ...described,
      description: `${BASH_NOTE}\n\n${described.description}`,
    }
  })
}
