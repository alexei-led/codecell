import { atom, type EngineInterface, type RenderInput, read, update } from 'claude-code'
import type { PaneState } from '../types'
import { readView } from './live'
import { calls, oneCall, running, type Screen } from './screens'
import { check, getManifest, readRuntimes, runtimeOf } from './versions'

export const PANE = 'codecell'

const shown = atom({ plugin: 'codecell', key: 'pane' } as const, {}, { shape: 'pane-3' })

// A key hook has 50 ms, too few to wait for a read.
let pane: PaneState = {}
// What j and k walk, in the order drawn, and the item that holds the focus.
let items: string[] = []
let focused: string | undefined

async function setPane($: EngineInterface, state: PaneState) {
  pane = state
  await update($, shown, () => state)
}

/** A reload, which a changed option makes, leaves the pane on what it showed. */
export async function restorePane($: EngineInterface) {
  pane = await read($, shown)
}

/** Opens the list of calls, or one call. */
export async function openPane($: EngineInterface, callId?: string) {
  await setPane($, { callId })
  // Versions can have changed since the last look.
  void check($)
  return $.ui.open({
    id: PANE,
    title: 'Code',
    focus: true,
    closeOnEscape: true,
    rows: 26,
    columns: 64,
  })
}

export function setFocused(element: string | undefined) {
  focused = element
}

/** Answers a key in the pane. False leaves the key to Claude Code. */
export function pressKey($: EngineInterface, key: string): boolean {
  if (key === 'escape' && pane.callId) {
    void setPane($, {})
    return true
  }
  if (key === 'j' || key === 'k') {
    const at = focused === undefined ? -1 : items.indexOf(focused)
    const next = items[key === 'j' ? at + 1 : Math.max(0, at - 1)]

    if (next) void $.ui.focus({ requestId: PANE, key: next })
    return true
  }
  return false
}

export async function drawPane($: EngineInterface, e: RenderInput<'Pane'>) {
  const kit = $.ui.resolve(e)
  const { Box, Text } = kit
  const view = await readView($)
  const runtimes = await readRuntimes($)
  const root = await $.session.root()
  const { callId } = await read($, shown)
  const { version } = await getManifest($)
  const width = Math.max(24, e.props.bodyColumns)

  items = []

  const screen: Screen = {
    kit,
    width,
    view,
    item: key => {
      items.push(key)
      return key
    },
    show: id => () => setPane($, { callId: id }),
    back: () => setPane($, {}),
  }
  const one = callId ? view.recent.find(({ id }) => id === callId) : undefined
  const body = one ? (
    oneCall($, screen, one)
  ) : (
    <Box flexDirection="column">
      {running($, screen)}
      {calls($, screen)}
    </Box>
  )

  const count = (view.cell ? 1 : 0) + view.jobs.length
  const status = count > 0 ? `● ${count} running` : ''
  const python = runtimeOf('python', runtimes, root).version
  const bun = runtimeOf('ts', runtimes, root)
  const versions = [
    python && `py ${python}`,
    bun.isMissing ? 'no bun' : bun.version && `bun ${bun.version}`,
  ]
    .filter(Boolean)
    .join(' · ')
  const sandbox = `sandbox ${view.isSandboxed ? 'on' : 'off'}`
  const name = `codecell ${version}`
  // The versions give way: the sandbox must show, and `doctor` has them.
  const isRoomy = `${name}  ${versions} · ${sandbox}  ${status}`.length <= width
  // Short names where the long ones do not fit.
  const keys = [
    ['j k move', 'j k'],
    ['enter open', '↵ open'],
    view.cell && ['s stop', 's stop'],
    view.jobs.length > 0 && ['x stop job', 'x job'],
    view.idle.length > 0 && ['r reset', 'r reset'],
    ['esc close', 'esc close'],
  ].filter(key => !!key)
  const long = keys.map(([key]) => key).join(' · ')
  const footer = !e.props.isFocused
    ? 'click here or press ctrl+x tab for keys'
    : one
      ? '↑↓ scroll · esc back'
      : long.length <= width
        ? long
        : keys.map(([, key]) => key).join(' · ')

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" gap={2}>
        <Text wrap="truncate">
          <Text bold>codecell</Text>
          <Text dimColor> {version}</Text>
          {'  '}
          {isRoomy && versions && <Text dimColor>{versions} · </Text>}
          <Text color={view.isSandboxed ? undefined : 'warning'}>{sandbox}</Text>
        </Text>
        <Box flexShrink={0}>
          <Text color="suggestion">{status}</Text>
        </Box>
      </Box>
      <Box flexDirection="column" overflowY="scroll">
        {body}
      </Box>
      <Text dimColor wrap="truncate">
        {footer}
      </Text>
    </Box>
  )
}
