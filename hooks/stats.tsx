import { atom, type EngineInterface, read, update } from 'claude-code'
import type { Stats, StatsState, StatsView } from '../types'
import { describe } from './kernel'
import { callRow, meter, rule, type Screen } from './screens'
import { linesOf } from './text'

const state = atom(
  { plugin: 'codecell', key: 'stats' } as const,
  { days: 7 },
  { shape: 'stats-1' },
)

export function readStats($: EngineInterface) {
  return read($, state)
}

/** Runs the report over the records of every codecell data folder. */
export async function runUsage($: EngineInterface, args: string[]) {
  const { CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA = '' } = await $.process.hookEnv()
  const data = CLAUDE_PLUGIN_DATA.replace(/\/[^/]+\/?$/, '')
  const root = await $.session.root()
  const ran = await $.process.run(
    [
      // Not `sh`: a PATH that points into the project must not choose it.
      '/bin/sh',
      `${CLAUDE_PLUGIN_ROOT}/kernel/stats.sh`,
      root,
      `${CLAUDE_PLUGIN_ROOT}/scripts/usage.py`,
      '--data',
      data,
      ...args,
    ],
    { timeoutMs: 20_000 },
  )

  if (ran.exitCode !== 0)
    throw new Error(linesOf(ran.stderr).at(-1) || 'the report failed')
  return ran.stdout
}

let latest = 0

/** Reads the records for a period. A later call wins. */
export async function loadStats($: EngineInterface, days?: number) {
  const mine = ++latest
  const { days: shown, data } = await read($, state)
  const period = days ?? shown

  await update($, state, () => ({
    days: period,
    isLoading: true,
    // The last numbers stay up while the same period is read again.
    ...(period === shown && data ? { data } : {}),
  }))

  let next: StatsState

  try {
    const report = await runUsage($, ['--days', String(period), '--json'])

    next = { days: period, data: JSON.parse(report) as Stats }
  } catch (error) {
    next = { days: period, problem: describe(error) }
  }
  if (mine === latest) await update($, state, () => next)
}

const PERIODS = [
  { days: 1, label: '24h' },
  { days: 7, label: '7d' },
  { days: 3650, label: 'all' },
]

export const nextPeriod = (days: number) =>
  PERIODS[(PERIODS.findIndex(period => period.days === days) + 1) % PERIODS.length]!.days

const VIEWS: { id: StatsView; key: string; label: string }[] = [
  { id: 'overview', key: 'o', label: 'Overview' },
  { id: 'errors', key: 'e', label: 'Errors' },
  { id: 'savings', key: 's', label: 'Savings' },
]

export function amount(n: number) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`
  return n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n))
}

const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((100 * part) / whole)}%` : '-'

function bars({ kit: { Text } }: Screen, value: number, max: number, cells: number) {
  const [filled, rest] = meter(value, max, cells)

  return (
    <Text>
      <Text color="suggestion">{filled}</Text>
      <Text color="subtle">{rest}</Text>
    </Text>
  )
}

function overview(screen: Screen, found: Stats) {
  const {
    kit: { Box, Text },
    width,
  } = screen
  const { code, bash, days } = found
  const most = Math.max(1, ...days.map(([, calls]) => calls))
  const cells = Math.max(6, Math.min(22, width - 24))
  const ops = code.calls > 0 ? (found.ops / code.calls).toFixed(1) : '0'
  const look = [
    bash.big > 0 && `${bash.big} Bash outputs over 10k chars: try Code there`,
    found.denied > 0 && `${found.denied} calls refused by the permission check`,
    found.timeouts > 0 && `${found.timeouts} calls hit the time limit`,
  ].filter(line => typeof line === 'string')

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" flexWrap="wrap" columnGap={2}>
        <Text>
          <Text bold>{amount(code.calls)}</Text> calls{'  '}
          <Text color="success">{percent(code.ok, code.calls)} ok</Text>
          {'  '}
          <Text bold>{ops}</Text> ops/call
        </Text>
        <Text dimColor>
          Bash {amount(bash.calls)}, {percent(bash.ok, bash.calls)} ok
        </Text>
      </Box>
      <Text wrap="truncate">
        <Text color="success">{amount(found.kept)}</Text> chars not printed
        <Text dimColor>, at most {amount(found.kept / 4)} tokens saved</Text>
      </Text>
      {look.map(line => (
        <Text wrap="truncate">
          <Text color="warning">!</Text> {line}
        </Text>
      ))}
      <Text dimColor>{`${'DAY'.padEnd(7)}${'calls'.padEnd(cells + 8)}kept`}</Text>
      {days.slice(-5).map(([day, calls, kept]) => (
        <Box gap={1}>
          <Text>{day.slice(5)}</Text>
          {bars(screen, calls, most, cells)}
          <Text>{amount(calls).padStart(5)}</Text>
          <Text dimColor>{amount(kept).padStart(6)}</Text>
        </Box>
      ))}
    </Box>
  )
}

function errors(screen: Screen, found: Stats) {
  const {
    kit: { Box, Text },
    width,
    view,
  } = screen
  const most = Math.max(1, ...found.errors.map(([, count]) => count))
  const failed = view.recent.filter(({ outcome }) => outcome !== 'ok').slice(0, 3)

  return (
    <Box flexDirection="column">
      <Text dimColor>WHY CODE CALLS DID NOT END WELL</Text>
      {found.errors.length === 0 && <Text color="success">✓ All ended well.</Text>}
      {found.errors.map(([kind, count]) => (
        <Box gap={1}>
          <Text>
            <Text color="error">✗</Text> {kind.padEnd(22).slice(0, 22)}
          </Text>
          <Text>{String(count).padStart(5)}</Text>
          {bars(screen, count, most, Math.max(4, Math.min(24, width - 34)))}
        </Box>
      ))}
      {found.innerFailed > 0 && (
        <Text dimColor>
          {found.innerFailed} tool calls in code failed or were refused
        </Text>
      )}
      {failed.length > 0 && rule(screen)}
      {failed.length > 0 && <Text dimColor>LAST FAILED, IN THIS CONVERSATION</Text>}
      {failed.map(call => callRow(screen, call, width))}
    </Box>
  )
}

function savings(screen: Screen, found: Stats) {
  const {
    kit: { Box, Text },
    width,
  } = screen
  const { returned, printed, tools, code, bash } = found
  const cells = Math.max(6, Math.min(30, width - 28))
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

  return (
    <Box flexDirection="column">
      <Text dimColor>WHAT TOOL CALLS IN CODE RETURNED</Text>
      {[
        ['returned to code', returned],
        ['printed to model', printed],
      ].map(([label, chars]) => (
        <Box gap={1}>
          <Text>{String(label).padEnd(16)}</Text>
          {bars(screen, Number(chars), Math.max(1, returned, printed), cells)}
          <Text>{amount(Number(chars)).padStart(6)}</Text>
        </Box>
      ))}
      <Text dimColor wrap="truncate">
        Upper bound: with Bash the model might have asked for less.
      </Text>
      {rule(screen)}
      <Text
        dimColor
      >{`${'PER CALL'.padEnd(18)}${'Code'.padStart(9)}${'Bash'.padStart(9)}`}</Text>
      {[
        ['median output', amount(code.outputChars), amount(bash.outputChars)],
        ['median time', seconds(code.totalMs), seconds(bash.totalMs)],
        ['outputs over 10k', String(code.big), String(bash.big)],
      ].map(([label = '', ours = '', theirs = '']) => (
        <Text>{`${label.padEnd(18)}${ours.padStart(9)}${theirs.padStart(9)}`}</Text>
      ))}
      {tools.length > 0 && rule(screen)}
      {tools.length > 0 && <Text dimColor>TOOLS CALLED FROM CODE</Text>}
      {tools.slice(0, 4).map(([name, count, chars]) => (
        <Text wrap="truncate">{`${name.padEnd(18).slice(0, 18)}${amount(count).padStart(9)}${(chars > 0 ? amount(chars) : '-').padStart(9)}`}</Text>
      ))}
      <Text dimColor>
        side by side saved {seconds(found.parallelSavedMs)} · {found.hints} Bash hints
      </Text>
    </Box>
  )
}

export function statsScreen(
  screen: Screen,
  { days, data, isLoading, problem }: StatsState,
  shown: StatsView,
  actions: { view: (id: StatsView) => Promise<void>; period: () => Promise<void> },
) {
  const {
    kit: { Box, Button, Text },
    item,
  } = screen
  const period = PERIODS.find(each => each.days === days)?.label ?? `${days}d`

  return (
    <Box flexDirection="column">
      <Box gap={1} flexWrap="wrap">
        {VIEWS.map(({ id, key, label }) => (
          <Button
            key={item(`stats-${id}`)}
            label={label}
            hotkey={key}
            variant={id === shown ? 'primary' : 'secondary'}
            onPress={() => actions.view(id)}
          />
        ))}
        <Button
          key={item('stats-period')}
          label={`period ${period}`}
          hotkey="p"
          dimColor
          onPress={actions.period}
        />
      </Box>
      {rule(screen)}
      {problem && <Text color="error">✗ {problem}</Text>}
      {!data && !problem && (
        <Text dimColor>{isLoading ? 'Reading the records…' : 'Press v to read.'}</Text>
      )}
      {data && data.code.calls + data.bash.calls === 0 && (
        <Text dimColor>No calls in this period.</Text>
      )}
      {data &&
        data.code.calls + data.bash.calls > 0 &&
        (shown === 'errors'
          ? errors(screen, data)
          : shown === 'savings'
            ? savings(screen, data)
            : overview(screen, data))}
    </Box>
  )
}
