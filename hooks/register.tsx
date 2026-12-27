import type { Register } from 'claude-code'
import { setTurnRunning } from './background'
import { drawBand } from './band'
import { steerBash } from './bash'
import { drawCall, readVerbose } from './card'
import { callCode, runCode, type Setup } from './code'
import { readSandbox } from './kernel'
import { readLimits } from './limits'
import { clearProblem, publish, restore, setRunning, setSandbox, stopClock } from './live'
import { drawPane, openPane, PANE, pressKey, setFocused, setPane } from './pane'
import { endTurn } from './pool'
import { BASH_NOTE, PROMPT } from './steer'
import { describeTool, inputSchema, TOOL } from './tool'
import { save } from './usage'

/** What the mod hooks. Each hook's work is in the module it names. */
export const register: Register = (on, options) => {
  const limits = readLimits(options)
  const setup: Setup = { options, limits, broken: new Set() }

  // Added to the list rather than registered, so its name has no mcp__ prefix.
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)

    if (listed.value === undefined) return listed

    const { isOn, isAutoAllowed } = await readSandbox($)

    setSandbox(isOn)
    await publish($)
    return {
      value: [
        ...listed.value,
        {
          name: TOOL,
          description: describeTool(isOn, limits),
          mcp: false,
          isDeferred: false,
          runsCode: true,
          // An added tool runs unasked without this one.
          ...(isAutoAllowed ? {} : { isDestructive: true as const }),
          inputSchema: inputSchema(limits),
        },
      ],
    }
  })

  on('tool.call', { tool: TOOL }, ($, e, next) => callCode($, e, next))

  on('tool.run', { tool: TOOL }, ($, e, next) => runCode($, e, next, setup))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'codecell',
      description: 'Show running code, background jobs and past calls',
      // Stopping a cell is worth most while it runs.
      immediate: true,
    })
    await restore($)
    await setPane($, { tab: 'now' })
    await readVerbose($)
    setSandbox((await readSandbox($)).isOn)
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

  on('turn.start', async (_, e, next) => {
    if (!e.agentId) setTurnRunning(true)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) setTurnRunning(false)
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

  on('tool.call', { tool: 'Bash' }, ($, e, next) =>
    steerBash($, e, next, options.steer, setup.broken),
  )

  if (options.steer === 'off') return

  on('prompt.compose', async (_, e, next) => {
    const { sections } = await next(e)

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
