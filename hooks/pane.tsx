import {
  atom,
  type EngineInterface,
  type PluginOptions,
  type RenderInput,
  read,
  update,
} from 'claude-code'
import type { PaneState, Tab } from '../types'
import type { Limits } from './limits'
import { readView } from './live'
import {
  adjusted,
  calls,
  help,
  home,
  NARROW,
  oneCall,
  runtimes as runtimesScreen,
  type Screen,
  settings,
} from './screens'
import { loadStats, nextPeriod, readStats, statsScreen } from './stats'
import { check, getManifest, readRuntimes } from './versions'

export const PANE = 'codecell'
const isOurs = ({ id }: { id: string }) => id === PANE

const TABS: { id: Tab; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'calls', label: 'Calls' },
  { id: 'stats', label: 'Stats' },
  { id: 'runtimes', label: 'Runtimes' },
  { id: 'settings', label: 'Settings' },
]

const FOOTERS: Record<Tab, string> = {
  home: 'j k move · enter open · ← → tabs · ? keys · esc close',
  calls: 'j k move · enter open · ← → tabs · esc close',
  stats: 'o e s views · p period · v read again · ← → tabs · esc close',
  runtimes: 'v check again · ← → tabs · ? keys · esc close',
  settings: 'j k row · - + change · s save · z revert',
}

const shown = atom(
  { plugin: 'codecell', key: 'pane' } as const,
  { tab: 'home' },
  { shape: 'pane-2' },
)

// A key hook has 50 ms, too few to wait for a read.
let pane: PaneState = { tab: 'home' }
// What j and k walk, in the order drawn, and the item that holds the focus.
let items: string[] = []
let focused: string | undefined
// What - and + do, as the Settings tab was last drawn.
let adjust: ((row: string, direction: 1 | -1) => Promise<void>) | undefined

export async function setPane($: EngineInterface, state: PaneState) {
  pane = state
  await update($, shown, () => state)
}

/**
 * A reload, which saving an option makes, leaves the pane on the tab it showed.
 * A draft value that is now saved is no draft: kept, it would come back as one
 * after a later change in /config.
 */
export async function restorePane($: EngineInterface, options: PluginOptions) {
  const { draft = {}, ...state } = await read($, shown)
  const unsaved = Object.entries(draft).filter(
    ([name, value]) => String(options[name] ?? '') !== String(value),
  )

  await setPane($, { ...state, draft: Object.fromEntries(unsaved) })
  // Only for a pane that shows: a closed one reads nothing.
  if (state.tab === 'stats' && (await $.ui.panes().catch(() => [])).some(isOurs))
    void loadStats($)
}

/** Another tab, or another view of one. The unsaved options stay. */
function go($: EngineInterface, state: Omit<PaneState, 'draft'>) {
  // Read on the way in. A change of view draws what was read.
  if (state.tab === 'stats' && pane.tab !== 'stats') void loadStats($)
  return setPane($, { ...state, draft: pane.draft })
}

export async function openPane($: EngineInterface, tab?: Tab) {
  if (tab) await go($, { tab })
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
  const { tab, callId, isHelp } = pane

  if (key === 'escape' && (callId || isHelp)) {
    void go($, { tab })
    return true
  }
  if (key === 'left' || key === 'right') {
    const at = TABS.findIndex(({ id }) => id === tab) + (key === 'left' ? -1 : 1)
    const next = TABS[at]

    if (next) void go($, { tab: next.id })
    return true
  }
  if (key === 'j' || key === 'k') {
    const at = focused === undefined ? -1 : items.indexOf(focused)
    const next = items[key === 'j' ? at + 1 : Math.max(0, at - 1)]

    if (next) void $.ui.focus({ requestId: PANE, key: next })
    return true
  }
  if (key === 'v' && tab === 'stats' && !isHelp) {
    void loadStats($)
    return true
  }
  if (adjust && !callId && !isHelp && ['-', '+', '='].includes(key)) {
    if (focused?.startsWith('row-')) void adjust(focused.slice(4), key === '-' ? -1 : 1)
    return true
  }
  return false
}

export async function drawPane(
  $: EngineInterface,
  e: RenderInput<'Pane'>,
  options: PluginOptions,
  limits: Limits,
) {
  const kit = $.ui.resolve(e)
  const { Box, Button, Text } = kit
  const view = await readView($)
  const runtimes = await readRuntimes($)
  const root = await $.session.root()
  const state = await read($, shown)
  const stats = await readStats($)
  const { isHelp, callId, draft = {}, statsView = 'overview' } = state
  const tab = TABS.some(({ id }) => id === state.tab) ? state.tab : 'home'
  const manifest = await getManifest($)
  const width = Math.max(24, e.props.bodyColumns)
  const running = (view.cell ? 1 : 0) + view.jobs.length

  items = []

  const screen: Screen = {
    kit,
    width,
    view,
    runtimes,
    root,
    options,
    limits,
    manifest,
    draft,
    item: key => {
      items.push(key)
      return key
    },
    show: id => () => go($, { tab: 'calls', callId: id }),
    back: () => go($, { tab }),
    setDraft: next => setPane($, { ...pane, draft: next }),
  }

  adjust =
    tab === 'settings'
      ? async (row, direction) => {
          const draft = pane.draft ?? {}
          const next = adjusted({ ...screen, draft }, row, direction)

          if (next !== undefined)
            await setPane($, { ...pane, draft: { ...draft, [row]: next } })
        }
      : undefined

  // Called by name: Claude Code follows `$` only through a call it can read.
  const drawTab = () =>
    tab === 'calls'
      ? calls(screen)
      : tab === 'runtimes'
        ? runtimesScreen($, screen)
        : tab === 'settings'
          ? settings($, screen)
          : tab === 'stats'
            ? statsScreen(screen, stats, statsView, {
                view: id => go($, { tab, statsView: id }),
                period: () => loadStats($, nextPeriod(stats.days)),
              })
            : home($, screen)
  const one = callId ? view.recent.find(({ id }) => id === callId) : undefined
  const body = isHelp ? help(screen) : one ? oneCall($, screen, one) : drawTab()
  const status = view.problem
    ? { text: '✗ problem', color: 'error' }
    : running > 0
      ? { text: `● ${running} running`, color: 'warning' }
      : view.idle.length > 0
        ? { text: '○ idle', color: 'success' }
        : { text: '○ not started', color: 'inactive' }
  // Below this the numbers do not fit beside five tabs.
  const isWide = width >= 74

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between">
        <Text wrap="truncate">
          <Text color="claude">▌</Text>
          <Text bold>codecell</Text>
          <Text dimColor> {manifest.version}</Text>
        </Text>
        <Box gap={2} flexShrink={0}>
          <Text color={status.color}>{status.text}</Text>
          {width >= NARROW && (
            <Text>
              <Text dimColor>sandbox </Text>
              <Text color={view.isSandboxed ? 'success' : 'warning'}>
                {view.isSandboxed ? '● on' : '○ off'}
              </Text>
            </Text>
          )}
        </Box>
      </Box>
      <Box gap={1} flexWrap="wrap">
        {TABS.map(({ id, label }, i) => (
          <Button
            key={`tab-${id}`}
            label={`${isWide ? `${i + 1} ` : ''}${label}${id === 'home' && running > 0 ? ' ●' : ''}`}
            hotkey={String(i + 1)}
            variant={id === tab && !isHelp ? 'primary' : 'secondary'}
            onPress={() => go($, { tab: id })}
          />
        ))}
        <Button
          key="help"
          label="?"
          hotkey="?"
          variant={isHelp ? 'primary' : 'secondary'}
          onPress={() => go($, { tab, isHelp: !isHelp })}
        />
      </Box>
      <Box flexDirection="column" overflowY="scroll">
        {body}
      </Box>
      <Text dimColor wrap="truncate">
        {!e.props.isFocused
          ? 'click here or press ctrl+x tab for keys'
          : one || isHelp
            ? '↑↓ scroll · esc back'
            : FOOTERS[tab]}
      </Text>
    </Box>
  )
}
