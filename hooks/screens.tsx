import type {
  Elements,
  EngineInterface,
  PluginOptions,
  RenderChildren,
  RenderSurface,
} from 'claude-code'
import type { Call, Language, Runtimes, View } from '../types'
import { reset, save } from './actions'
import { factsOf, warningOf } from './card'
import { stopJob } from './jobs'
import type { Limits } from './limits'
import { clearProblem, publish, textOf } from './live'
import {
  CHOICE_ABOUT,
  type ChoiceName,
  isChoice,
  isProgram,
  LONGEST,
  type Manifest,
  NAMES,
  OPTIONS,
  type OptionName,
  parse,
  shown,
  type Values,
  valuesOf,
} from './options'
import { stopMain } from './pool'
import { clock, linesOf, plural, short, time } from './text'
import { brief, check, rowsOf, runtimeOf } from './versions'

/** What a screen draws from, and what its buttons do. */
export type Screen = {
  kit: Elements[RenderSurface]
  /** Cells across the pane's body. */
  width: number
  view: View
  runtimes: Runtimes
  root: string
  options: PluginOptions
  limits: Limits
  manifest: Manifest
  draft: Record<string, string | number>
  /** Registers an item that j and k walk, and returns its key. */
  item: (key: string) => string
  show: (callId: string) => () => Promise<void>
  back: () => Promise<void>
  setDraft: (draft: Record<string, string | number>) => Promise<void>
}

/** Below this, things stack instead of sitting side by side. */
export const NARROW = 56

export const clip = (text: string, width: number) =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text

/** A level in cells: the filled part and the rest. Any level above none shows. */
export function meter(value: number, max: number, cells: number) {
  const filled =
    value > 0 ? Math.min(cells, Math.max(1, Math.round((value / max) * cells))) : 0

  return ['▰'.repeat(filled), '▱'.repeat(cells - filled)] as const
}

const BLOCKS = '▁▂▃▄▅▆▇█'

/** One bar for each run time, the oldest first. A square root keeps short ones apart. */
export function spark(times: number[]) {
  const top = Math.sqrt(Math.max(1, ...times))

  return times
    .map(ms => BLOCKS[Math.min(7, Math.floor((Math.sqrt(ms) / top) * 7.99))])
    .join('')
}

/** Tool calls that code made, over the calls that the pane keeps. */
export function toolTotals(calls: Call[]) {
  const totals = new Map<string, number>()

  for (const { tools } of calls)
    for (const [tool, count] of Object.entries(tools ?? {}))
      totals.set(tool, (totals.get(tool) ?? 0) + count)
  return [...totals].sort(([, a], [, b]) => b - a)
}

const kilo = (chars: number) =>
  chars < 1000 ? String(chars) : `${Math.round(chars / 1000)}k`

const keptBy = (calls: Call[]) => calls.reduce((sum, call) => sum + call.keptChars, 0)

const mark = ({ kit: { Text } }: Screen, { outcome }: Call) =>
  outcome === 'interrupted' ? (
    <Text dimColor>■</Text>
  ) : outcome === 'ok' ? (
    <Text color="success">✓</Text>
  ) : (
    <Text color="error">✗</Text>
  )

/** A titled card. `side` sits at the right of its title. */
function card(
  { kit: { Box, Text } }: Screen,
  title: string,
  side: RenderChildren,
  body: RenderChildren,
  color = 'subtle',
  width?: number,
) {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={color}
      paddingX={1}
      width={width}
    >
      <Box justifyContent="space-between">
        <Text bold>{title}</Text>
        {side}
      </Box>
      {body}
    </Box>
  )
}

export const rule = ({ kit: { Text }, width }: Screen) => (
  <Text color="subtle">{'─'.repeat(width - 1)}</Text>
)

export function callRow(screen: Screen, call: Call, width: number) {
  const {
    kit: { Button, Text },
    item,
    show,
  } = screen
  const start = ` ${time(call.at)} ${short(call.language)}  `
  const end = `${(call.runMs / 1000).toFixed(1)} s`.padStart(9)
  const room = Math.max(0, width - start.length - end.length - 3)

  return (
    <Button
      key={item(`call-${call.id}`)}
      plain
      label={call.title || 'call'}
      onPress={show(call.id)}
    >
      {mark(screen, call)}
      <Text dimColor>{start}</Text>
      {clip(call.title, room).padEnd(room)}
      <Text dimColor>{end}</Text>
    </Button>
  )
}

function problem($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    view,
    item,
    show,
  } = screen

  return (
    view.problem && (
      <Box flexDirection="column">
        <Text color="error" wrap="truncate">
          ✗ {view.problem.text}
        </Text>
        <Box gap={1}>
          <Button
            key={item('problem')}
            label="show the call"
            onPress={show(view.problem.callId)}
          />
          <Button
            key={item('dismiss')}
            label="dismiss"
            hotkey="d"
            onPress={async () => {
              clearProblem()
              await publish($)
            }}
          />
        </Box>
      </Box>
    )
  )
}

const LANGUAGE = { python: 'Python', ts: 'TypeScript' } as const

/** What an interpreter is doing, and the color that says it. */
function stateOf({ view, runtimes, root }: Screen, language: Language) {
  const isRunning =
    view.cell?.language === language || view.jobs.some(job => job.language === language)

  if (isRunning) return { text: '● running', color: 'warning' }
  if (runtimeOf(language, runtimes, root).isMissing)
    return { text: '✗ not found', color: 'error' }
  if (view.idle.includes(language)) return { text: '○ idle', color: 'success' }
  return { text: '○ not started', color: 'inactive' }
}

/** The version of an interpreter, and where it comes from. */
function versionOf(screen: Screen, language: Language) {
  const { runtimes, root } = screen
  const found = runtimeOf(language, runtimes, root)
  const where =
    found.isStarted && language === 'python'
      ? brief(found.path ?? '', root)
      : (found.from ?? '')

  if (found.isMissing) return { version: 'Bun', where: 'TS and JS are off' }
  if (!found.version)
    return {
      version: '',
      where: runtimes.isChecked ? 'shows after a call' : 'checking…',
    }
  return {
    version: language === 'ts' ? `Bun ${found.version}` : found.version,
    where,
  }
}

function interpreters(screen: Screen) {
  const {
    kit: { Box, Text },
    width,
    view,
  } = screen
  const languages: Language[] = ['python', 'ts']

  if (width < NARROW)
    return card(
      screen,
      'Interpreters',
      undefined,
      languages.map(language => {
        const state = stateOf(screen, language)
        const { version } = versionOf(screen, language)

        return (
          <Box justifyContent="space-between">
            <Text wrap="truncate">
              {short(language)} <Text dimColor>{version}</Text>
            </Text>
            <Text color={state.color}>{state.text}</Text>
          </Box>
        )
      }),
    )

  const half = Math.floor((width - 1) / 2)

  return (
    <Box gap={1}>
      {languages.map(language => {
        const state = stateOf(screen, language)
        const { version, where } = versionOf(screen, language)

        return card(
          screen,
          LANGUAGE[language],
          <Text color={state.color}>{state.text}</Text>,
          <Text wrap="truncate-middle">
            <Text bold>{version}</Text> <Text dimColor>{where}</Text>
          </Text>,
          view.cell?.language === language ? 'warning' : 'subtle',
          half,
        )
      })}
    </Box>
  )
}

/** The running call and the background jobs, each with its stop. */
function running($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    width,
    view,
    limits,
    item,
  } = screen
  const { now, cell, jobs } = view
  // As the kernel counts: the limit leaves out the waits for tools.
  const spent = (cell?.codeMs ?? 0) / 1000
  const [filled, rest] = meter(
    spent,
    cell?.limit ?? limits.timeout,
    width < NARROW ? 10 : 18,
  )

  return (
    <Box flexDirection="column">
      {cell && (
        <Box flexDirection="column">
          <Box justifyContent="space-between" gap={1}>
            <Text wrap="truncate">
              <Text color="warning">●</Text> <Text dimColor>{short(cell.language)}</Text>{' '}
              {cell.title}
            </Text>
            <Box flexShrink={0}>
              <Button
                key={item('stop')}
                label="stop"
                hotkey="s"
                onPress={() => stopMain($)}
              />
            </Box>
          </Box>
          <Text wrap="truncate">
            {'  '}
            <Text color="warning">{filled}</Text>
            <Text color="subtle">{rest}</Text>
            <Text dimColor>
              {`  ${clock(now - cell.startedAt)} · code ${Math.floor(spent)}s of ${cell.limit ?? limits.timeout}s`}
              {cell.calls > 0 && `  ${plural(cell.calls, 'call')}`}
              {cell.last && ` · ${cell.last}`}
            </Text>
          </Text>
        </Box>
      )}
      {jobs.map((job, i) => (
        <Box justifyContent="space-between" gap={1}>
          <Text wrap="truncate">
            <Text color="suggestion">●</Text>{' '}
            <Text dimColor>
              {job.id} {short(job.language)} {clock(now - job.startedAt)}
            </Text>{' '}
            {job.title}
          </Text>
          <Box flexShrink={0} gap={1}>
            <Button
              key={item(`stop-${job.id}`)}
              label="stop"
              hotkey={i === 0 ? 'x' : undefined}
              onPress={() => stopJob($, job.id, true)}
            />
            <Button
              key={item(`copy-${job.id}`)}
              label={width < NARROW ? 'copy' : 'copy path'}
              dimColor
              onPress={press =>
                $.ui.copy({ text: job.output ?? '', surface: press.surface })
              }
            />
          </Box>
        </Box>
      ))}
      {!cell && jobs.length === 0 && <Text dimColor>○ Nothing runs.</Text>}
    </Box>
  )
}

function recent(screen: Screen) {
  const {
    kit: { Box, Text },
    width,
    view,
  } = screen
  const calls = view.recent

  if (calls.length === 0)
    return (
      <Text dimColor>
        No calls yet. Ask Claude to use <Text color="claude">Code</Text>.
      </Text>
    )

  const last = calls.slice(0, 8).reverse()
  const kept = keptBy(calls)

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between">
        <Box gap={1}>
          <Text dimColor>RECENT</Text>
          <Box>{last.map(call => mark(screen, call))}</Box>
          <Text color="suggestion">{spark(last.map(call => call.runMs))}</Text>
        </Box>
        {kept >= 1000 && (
          <Text color="success">
            {kilo(kept)} {width < NARROW ? 'kept' : 'chars kept in code'}
          </Text>
        )}
      </Box>
      {calls.slice(0, view.cell ? 2 : 3).map(call => callRow(screen, call, width))}
    </Box>
  )
}

/** The versions in one line, or two. */
function toolchain(screen: Screen) {
  const {
    kit: { Box, Text },
    runtimes,
    root,
  } = screen

  if (!runtimes.isChecked) return <Text dimColor>Checking versions…</Text>
  return (
    <Box flexWrap="wrap" columnGap={2}>
      {rowsOf(runtimes, root).map(row => (
        <Text>
          <Text
            color={
              row.state === 'ok' ? 'success' : row.state === 'bad' ? 'error' : 'inactive'
            }
          >
            {row.state === 'ok' ? '✓' : row.state === 'bad' ? '✗' : '○'}
          </Text>{' '}
          <Text dimColor>{row.name}</Text> {row.version}
        </Text>
      ))}
    </Box>
  )
}

export function home($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    view,
    item,
  } = screen

  return (
    <Box flexDirection="column">
      {problem($, screen)}
      {interpreters(screen)}
      {running($, screen)}
      {view.idle.length > 0 && (
        <Box gap={1}>
          <Text dimColor>○ {view.idle.map(short).join(', ')} idle, variables kept</Text>
          <Button
            key={item('reset')}
            label="reset"
            hotkey="r"
            dimColor
            onPress={async () => {
              $.ui.toast(await reset($))
            }}
          />
        </Box>
      )}
      {rule(screen)}
      {recent(screen)}
      {rule(screen)}
      {toolchain(screen)}
    </Box>
  )
}

export function calls(screen: Screen) {
  const {
    kit: { Box, Text },
    width,
    view,
  } = screen

  if (view.recent.length === 0) return <Text dimColor>No calls yet.</Text>
  return card(
    screen,
    'Calls',
    <Text dimColor>
      {view.recent.length} · {kilo(keptBy(view.recent))} chars kept in code
    </Text>,
    <Box flexDirection="column">
      {view.recent.map(call => callRow(screen, call, width - 4))}
    </Box>,
  )
}

export function oneCall($: EngineInterface, screen: Screen, call: Call) {
  const {
    kit: { Box, Button, Code, Text },
    width,
    item,
    back,
  } = screen
  const text = textOf(call.id)

  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        {mark(screen, call)} {call.title}
      </Text>
      <Text dimColor wrap="truncate">
        {`  ${time(call.at)} · ${short(call.language)} · ${factsOf(call)}`}
      </Text>
      {warningOf(call) && <Text color="warning">{`  ${warningOf(call)}`}</Text>}
      <Box gap={1}>
        <Button key={item('back')} label="‹ back" hotkey="b" onPress={back} />
        <Button
          key={item('jump')}
          label={width < NARROW ? 'transcript' : 'show in transcript'}
          hotkey="t"
          onPress={() => $.ui.scroll({ to: { requestId: call.id }, block: 'center' })}
        />
        {text && (
          <Button
            key={item('copy')}
            label={width < NARROW ? 'copy' : 'copy code'}
            hotkey="c"
            onPress={press => $.ui.copy({ text: text.code, surface: press.surface })}
          />
        )}
      </Box>
      <Text dimColor>{'── code '.padEnd(width - 1, '─')}</Text>
      {text ? (
        <Code
          source={linesOf(text.code).join('\n')}
          language={call.language === 'ts' ? 'typescript' : 'python'}
          startLine={1}
        />
      ) : (
        <Text dimColor>Not kept after a reload. See the transcript.</Text>
      )}
      {text && <Text dimColor>{'── output '.padEnd(width - 1, '─')}</Text>}
      {text && <Text>{linesOf(text.output).join('\n')}</Text>}
    </Box>
  )
}

export function runtimes($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    width,
    view,
    runtimes: found,
    root,
    item,
  } = screen
  const rows = rowsOf(found, root)
  const bun = rows.find(row => row.name === 'Bun')!
  const used = toolTotals(view.recent)
  const most = used[0]?.[1] ?? 1
  const line = ({ state, name, version, note }: (typeof rows)[number]) => (
    <Text wrap="truncate-middle">
      <Text color={state === 'ok' ? 'success' : state === 'bad' ? 'error' : 'inactive'}>
        {state === 'ok' ? '✓' : state === 'bad' ? '✗' : '○'}
      </Text>{' '}
      <Text bold>{name.padEnd(12)}</Text>
      {version && `${version}  `}
      <Text dimColor>{note}</Text>
    </Text>
  )
  return (
    <Box flexDirection="column">
      {card(
        screen,
        'Runtimes',
        <Button
          key={item('check')}
          label="check again"
          hotkey="v"
          onPress={async () => {
            await check($)
          }}
        />,
        <Box flexDirection="column">
          {rows.slice(0, 2).map(line)}
          {bun.fix && (
            <Box gap={1}>
              <Text color="warning" wrap="truncate">
                {'  '}
                {bun.fix}
              </Text>
              <Button
                key={item('install')}
                label="copy"
                onPress={press =>
                  $.ui.copy({
                    text: 'brew install oven-sh/bun/bun',
                    surface: press.surface,
                  })
                }
              />
            </Box>
          )}
        </Box>,
        bun.state === 'bad' ? 'error' : 'subtle',
      )}
      {card(
        screen,
        'Tools',
        undefined,
        <Box flexDirection="column">
          {rows.slice(2).map(line)}
          <Text>
            <Text color={view.isSandboxed ? 'success' : 'warning'}>
              {view.isSandboxed ? '●' : '○'}
            </Text>{' '}
            <Text bold>{'sandbox'.padEnd(12)}</Text>
            {view.isSandboxed ? 'on' : 'off'}
          </Text>
          {!view.isSandboxed && (
            <Text color="warning" wrap="wrap">
              {'  '}permission rules do not see plain code: /sandbox
            </Text>
          )}
        </Box>,
      )}
      {card(
        screen,
        'Called from code',
        <Text dimColor>last {plural(view.recent.length, 'call')}</Text>,
        used.length === 0 ? (
          <Text dimColor>No tool calls yet.</Text>
        ) : (
          used.slice(0, 6).map(([tool, count]) => (
            <Text wrap="truncate">
              {clip(tool, 14).padEnd(15)}
              <Text color="suggestion">
                {'█'.repeat(
                  Math.max(1, Math.round((count / most) * Math.min(24, width - 28))),
                )}
              </Text>
              <Text dimColor> {count}</Text>
            </Text>
          ))
        ),
      )}
    </Box>
  )
}

/** The options as the Settings tab holds them: what is saved, with the draft over it. */
export function draftOf({ options, manifest, draft }: Screen) {
  const saved = valuesOf(options, manifest)
  const next: Values = { ...saved, ...draft }

  return { saved, next, changed: NAMES.filter(name => next[name] !== saved[name]) }
}

const METER_MAX = { maxTimeout: LONGEST, backgroundTimeout: 7200 } as const

const isNumber = (name: string): name is NumberName =>
  ['timeout', 'maxTimeout', 'backgroundTimeout'].includes(name)

type NumberName = 'timeout' | 'maxTimeout' | 'backgroundTimeout'

/** What - or + makes of the option on a row. Nothing for a command. */
export function adjusted(screen: Screen, row: string, direction: 1 | -1) {
  const { next } = draftOf(screen)

  if (isChoice(row)) {
    const values: readonly string[] = OPTIONS[row].values

    return values.at((values.indexOf(String(next[row])) + direction) % values.length)
  }
  return isNumber(row) ? stepped(row, next, direction) : undefined
}

export function settings($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    width,
    manifest,
    draft,
    item,
    setDraft,
  } = screen
  const { saved, next, changed } = draftOf(screen)
  const change = (name: OptionName, value: string | number) =>
    setDraft({ ...draft, [name]: value })
  const label = (name: OptionName) => (
    <Box width={20} flexShrink={0}>
      <Text color="warning">{next[name] === saved[name] ? '  ' : '● '}</Text>
      {isProgram(name) ? (
        <Button
          key={item(`row-${name}`)}
          plain
          label={name}
          onPress={async press => {
            // A program to run is named here, not from a phone or a relay.
            if (press.surface !== 'terminal')
              return $.ui.toast(`Change ${name} in the terminal, or in /config.`)

            const keep = 'Keep'
            const standard = name === 'python' ? 'auto' : 'default'
            const answer = await $.ui
              .ask(
                `Which ${name} command? Now: ${shown(name, next[name])}. Type a new one under Other?`,
                [standard, keep],
              )
              .catch(() => keep)

            if (answer !== keep) await change(name, parse(name, answer, manifest))
          }}
        />
      ) : (
        <Button key={item(`row-${name}`)} plain label={name} onPress={() => {}} />
      )}
    </Box>
  )
  const number = (name: NumberName) => {
    const [filled, rest] = meter(
      Number(next[name]),
      name === 'timeout' ? Number(next.maxTimeout) : METER_MAX[name],
      12,
    )

    return (
      <Box>
        {label(name)}
        <Button
          key={`dec-${name}`}
          plain
          label="‹"
          onPress={() => change(name, stepped(name, next, -1))}
        />
        <Text> {`${next[name]}s`.padStart(5)} </Text>
        <Button
          key={`inc-${name}`}
          plain
          label="›"
          onPress={() => change(name, stepped(name, next, 1))}
        />
        {width >= NARROW && (
          <Text>
            {'  '}
            <Text color="claude">{filled}</Text>
            <Text color="subtle">{rest}</Text>
            {next[name] === manifest.defaults[name] && <Text dimColor> default</Text>}
          </Text>
        )}
      </Box>
    )
  }
  const choice = (name: ChoiceName) => (
    <Box flexDirection="column">
      <Box flexWrap="wrap">
        {label(name)}
        <Box gap={1}>
          {OPTIONS[name].values.map(value => (
            <Button
              key={`${name}-${value}`}
              plain
              label={`${next[name] === value ? '●' : '○'} ${value}`}
              dimColor={next[name] !== value}
              onPress={() => change(name, value)}
            />
          ))}
        </Box>
      </Box>
      <Text dimColor wrap="truncate">
        {'  '}
        {CHOICE_ABOUT[name][String(next[name])]}
      </Text>
    </Box>
  )
  const program = (name: 'python' | 'bun') => (
    <Box>
      {label(name)}
      <Text dimColor={next[name] === manifest.defaults[name]} wrap="truncate-middle">
        {shown(name, next[name])}
      </Text>
    </Box>
  )

  return (
    <Box flexDirection="column">
      {card(
        screen,
        'Time limits',
        undefined,
        <Box flexDirection="column">
          {number('timeout')}
          {number('maxTimeout')}
          {number('backgroundTimeout')}
        </Box>,
      )}
      {card(
        screen,
        'When Claude uses Code',
        undefined,
        <Box flexDirection="column">
          {choice('use')}
          {choice('steer')}
        </Box>,
      )}
      {card(
        screen,
        'Commands',
        <Text color="warning">{width >= NARROW && 'commands run as programs'}</Text>,
        <Box flexDirection="column">
          {program('python')}
          {program('bun')}
        </Box>,
      )}
      {changed.length > 0 ? (
        <Box gap={1}>
          <Text color="warning">● {changed.length} unsaved</Text>
          <Button
            key={item('save')}
            label="save"
            hotkey="s"
            variant="primary"
            onPress={async press => {
              if (changed.some(isProgram) && press.surface !== 'terminal')
                return $.ui.toast('Save a command change in the terminal.')

              const said = await save(
                $,
                Object.fromEntries(changed.map(name => [name, next[name]])),
                saved,
              )

              if (said.startsWith('✓')) await setDraft({})
              $.ui.toast(said)
            }}
          />
          <Button
            key={item('revert')}
            label="revert"
            hotkey="z"
            onPress={() => setDraft({})}
          />
        </Box>
      ) : (
        <Text dimColor wrap="truncate">
          <Text color="success">✓ saved</Text> · same rows as /config
        </Text>
      )}
    </Box>
  )
}

/** One press of ‹ or ›. A time limit stays within its bounds. */
export function stepped(name: NumberName, values: Values, direction: 1 | -1) {
  const step = { timeout: 30, maxTimeout: 60, backgroundTimeout: 600 }[name]
  const now = Number(values[name])
  const least = name === 'maxTimeout' ? Number(values.timeout) : Math.min(step, now)
  const most =
    name === 'timeout'
      ? Number(values.maxTimeout)
      : name === 'maxTimeout'
        ? LONGEST
        : Number.MAX_SAFE_INTEGER

  return Math.min(most, Math.max(least, now + direction * step))
}

const KEYS = [
  ['1 – 5 ← →', 'tabs'],
  ['j k tab', 'next or previous item'],
  ['enter', 'open or press the item'],
  ['↑ ↓', 'scroll'],
  ['b esc', 'back; esc in a list closes'],
  ['s', 'stop the running call; in Settings, save'],
  ['x', 'stop the oldest job'],
  ['r', 'reset the idle interpreters'],
  ['d', 'dismiss a problem'],
  ['- +', 'in Settings: change the value'],
  ['z', 'in Settings: revert'],
  ['o e s p', 'in Stats: overview, errors, savings, period'],
  ['v', 'in Runtimes and Stats: read again'],
  ['t c', 'in an open call: go to it, copy its code'],
]

export function help(screen: Screen) {
  const {
    kit: { Box, Link, Text },
    manifest,
  } = screen

  return (
    <Box flexDirection="column">
      {card(
        screen,
        'Keys',
        undefined,
        <Box flexDirection="column">
          {KEYS.map(([keys, does]) => (
            <Box>
              <Box width={14} flexShrink={0}>
                <Text>{keys}</Text>
              </Box>
              <Text dimColor>{does}</Text>
            </Box>
          ))}
        </Box>,
      )}
      {card(
        screen,
        'About',
        <Text dimColor>{manifest.version}</Text>,
        <Box flexDirection="column">
          <Text>
            <Text dimColor>commands </Text>/codecell help
          </Text>
          <Link href="https://github.com/alexei-led/codecell" />
        </Box>,
      )}
    </Box>
  )
}
