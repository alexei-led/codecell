import {
  atom,
  type EngineInterface,
  type PluginOptions,
  type RenderInput,
  read,
  update,
} from 'claude-code'
import type { Call, PaneState, Tab } from '../types'
import { factsOf } from './card'
import { stopJob } from './jobs'
import type { Limits } from './limits'
import { clearProblem, publish, readView, textOf } from './live'
import { resetMain, stopMain } from './pool'
import { clock, linesOf, plural, short } from './text'

export const PANE = 'codecell'

const TABS: { id: Tab; label: string }[] = [
  { id: 'now', label: 'Now' },
  { id: 'calls', label: 'Calls' },
  { id: 'setup', label: 'Setup' },
]

const KEYS = [
  ['1 2 3 ← →', 'tabs'],
  ['j k tab', 'next or previous item'],
  ['enter', 'open or press the item'],
  ['↑ ↓', 'scroll'],
  ['b esc', 'back; esc in a list closes'],
  ['s', 'stop the running call'],
  ['x', 'stop the oldest job'],
  ['r', 'reset the idle interpreters'],
  ['d', 'dismiss a problem'],
  ['t', 'in an open call: go to it in the transcript'],
  ['c', 'in an open call: copy its code'],
]

const shown = atom({ plugin: 'codecell', key: 'pane' } as const, { tab: 'now' })

// A key hook has 50 ms, too few to wait for a read.
let pane: PaneState = { tab: 'now' }
// What j and k walk, in the order drawn, and the item that holds the focus.
let items: string[] = []
let focused: string | undefined

export async function setPane($: EngineInterface, state: PaneState) {
  pane = state
  await update($, shown, () => state)
}

export async function openPane($: EngineInterface, tab?: Tab) {
  if (tab) await setPane($, { tab })
  return $.ui.open({
    id: PANE,
    title: 'Code',
    focus: true,
    closeOnEscape: true,
    rows: 22,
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
    void setPane($, { tab })
    return true
  }
  if (key === 'left' || key === 'right') {
    const at = TABS.findIndex(({ id }) => id === tab) + (key === 'left' ? -1 : 1)
    const next = TABS[at]

    if (next) void setPane($, { tab: next.id })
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

async function reset($: EngineInterface) {
  const yes = 'Reset'
  const answer = await $.ui
    .ask('Reset the idle Code interpreters? Their variables are lost.', [yes, 'Keep'])
    .catch(() => 'Keep')

  if (answer !== yes) return
  await resetMain($)
  await publish($)
}

const time = (at: number) => {
  const date = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')

  return `${two(date.getHours())}:${two(date.getMinutes())}`
}

const clip = (text: string, width: number) =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text

export async function drawPane(
  $: EngineInterface,
  e: RenderInput<'Pane'>,
  options: PluginOptions,
  limits: Limits,
) {
  const { Box, Button, Code, Text } = $.ui.resolve(e)
  const { now, cell, jobs, idle, problem, recent, isSandboxed } = await readView($)
  const { tab, isHelp, callId } = await read($, shown)
  const width = Math.max(24, e.props.bodyColumns)
  const isActive = cell !== undefined || jobs.length > 0

  items = []

  const item = (key: string) => {
    items.push(key)
    return key
  }
  const rule = (title: string) => (
    <Text dimColor>{`── ${title} `.padEnd(width - 1, '─')}</Text>
  )
  const mark = ({ outcome }: Call) =>
    outcome === 'interrupted' ? (
      <Text dimColor>■</Text>
    ) : outcome === 'ok' ? (
      <Text color="success">✓</Text>
    ) : (
      <Text color="error">✗</Text>
    )
  const show = (id: string) => () => setPane($, { tab: 'calls', callId: id })
  const row = (call: Call) => {
    const start = ` ${time(call.at)} ${short(call.language)}  `
    const end = `${(call.runMs / 1000).toFixed(1)} s`.padStart(9)
    const room = width - start.length - end.length - 3

    return (
      <Button
        key={item(`call-${call.id}`)}
        plain
        label={call.title || 'call'}
        onPress={show(call.id)}
      >
        {mark(call)}
        <Text dimColor>{start}</Text>
        {clip(call.title, room).padEnd(room)}
        <Text dimColor>{end}</Text>
      </Button>
    )
  }

  const drawNow = () => (
    <Box flexDirection="column">
      {problem && (
        <Box flexDirection="column" marginBottom={1}>
          <Text color="error" wrap="truncate">
            ✗ {problem.text}
          </Text>
          <Box gap={1}>
            <Button
              key={item('problem')}
              label="show the call"
              onPress={show(problem.callId)}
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
      )}
      {cell && (
        <Box flexDirection="column" marginBottom={1}>
          <Text wrap="truncate">
            <Text color="warning">●</Text> {short(cell.language)}{' '}
            {clock(now - cell.startedAt)}{' '}
            <Text dimColor>
              {[cell.calls > 0 && plural(cell.calls, 'call'), cell.last]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </Text>
          <Text wrap="truncate">{`  ${cell.title}`}</Text>
          <Button
            key={item('stop')}
            label="stop"
            hotkey="s"
            onPress={() => stopMain($)}
          />
        </Box>
      )}
      {jobs.map((job, i) => (
        <Box flexDirection="column" marginBottom={1}>
          <Text wrap="truncate">
            <Text color="suggestion">●</Text> {job.id} {short(job.language)}{' '}
            {clock(now - job.startedAt)}
          </Text>
          <Text wrap="truncate">{`  ${job.title}`}</Text>
          <Box gap={1}>
            <Button
              key={item(`stop-${job.id}`)}
              label="stop"
              hotkey={i === 0 ? 'x' : undefined}
              onPress={() => stopJob($, job.id, true)}
            />
            <Button
              key={item(`copy-${job.id}`)}
              label={width < 56 ? 'copy' : 'copy output path'}
              dimColor
              onPress={press =>
                $.ui.copy({ text: job.output ?? '', surface: press.surface })
              }
            />
          </Box>
        </Box>
      ))}
      {!isActive && <Text dimColor>Nothing runs.</Text>}
      {!isActive && recent[0] && row(recent[0])}
      {idle.length > 0 && (
        <Box gap={1} marginTop={isActive ? 0 : 1}>
          <Text dimColor>○ {idle.map(short).join(', ')} idle, variables kept</Text>
          <Button
            key={item('reset')}
            label="reset"
            hotkey="r"
            dimColor
            onPress={() => reset($)}
          />
        </Box>
      )}
    </Box>
  )

  const drawOne = (call: Call) => {
    const text = textOf(call.id)

    return (
      <Box flexDirection="column">
        <Text wrap="truncate">
          {mark(call)} {call.title}
        </Text>
        <Text dimColor wrap="truncate">
          {`  ${time(call.at)} · ${short(call.language)} · ${factsOf(call)}`}
        </Text>
        <Box gap={1}>
          <Button
            key={item('back')}
            label="‹ back"
            hotkey="b"
            onPress={() => setPane($, { tab })}
          />
          <Button
            key={item('jump')}
            label={width < 56 ? 'transcript' : 'show in transcript'}
            hotkey="t"
            onPress={() => $.ui.scroll({ to: { requestId: call.id }, block: 'center' })}
          />
          {text && (
            <Button
              key={item('copy')}
              label={width < 56 ? 'copy' : 'copy code'}
              hotkey="c"
              onPress={press => $.ui.copy({ text: text.code, surface: press.surface })}
            />
          )}
        </Box>
        {rule('code')}
        {text ? (
          <Code
            source={linesOf(text.code).join('\n')}
            language={call.language === 'ts' ? 'typescript' : 'python'}
            startLine={1}
          />
        ) : (
          <Text dimColor>Not kept after a reload. See the transcript.</Text>
        )}
        {text && rule('output')}
        {text && <Text>{linesOf(text.output).join('\n')}</Text>}
      </Box>
    )
  }

  const drawCalls = () => (
    <Box flexDirection="column">
      {recent.length === 0 && <Text dimColor>No calls yet.</Text>}
      {recent.map(row)}
    </Box>
  )

  const drawSetup = () => {
    const facts = [
      ['Python', String(options.python || "the project's, found by uv")],
      ['TypeScript', String(options.bun)],
      [
        'Sandbox',
        isSandboxed
          ? 'on: limits the code, as it does Bash'
          : 'off: permission rules do not see plain code',
      ],
      ['Steering', String(options.steer)],
      ['Time limit', `${limits.timeout} s, at most ${limits.maxTimeout} s when asked`],
      ['Background', `at most ${limits.backgroundTimeout} s`],
    ] as const

    return (
      <Box flexDirection="column">
        {facts.map(([name, value]) => (
          <Box>
            <Box width={12} flexShrink={0}>
              <Text dimColor>{name}</Text>
            </Box>
            <Text>{value}</Text>
          </Box>
        ))}
        <Text> </Text>
        <Text dimColor>
          Change these in /config, the sandbox in /sandbox. A changed option restarts the
          interpreters.
        </Text>
      </Box>
    )
  }

  const drawHelp = () => (
    <Box flexDirection="column">
      {KEYS.map(([keys, does]) => (
        <Box>
          <Box width={12} flexShrink={0}>
            <Text>{keys}</Text>
          </Box>
          <Text dimColor>{does}</Text>
        </Box>
      ))}
    </Box>
  )

  const one = callId ? recent.find(({ id }) => id === callId) : undefined
  const body = isHelp
    ? drawHelp()
    : one
      ? drawOne(one)
      : tab === 'calls'
        ? drawCalls()
        : tab === 'setup'
          ? drawSetup()
          : drawNow()

  return (
    <Box flexDirection="column">
      <Box gap={1} marginBottom={1}>
        {TABS.map(({ id, label }, i) => (
          <Button
            key={`tab-${id}`}
            label={`${width < 44 ? '' : `${i + 1} `}${label}${id === 'now' && isActive ? ' ●' : ''}`}
            hotkey={String(i + 1)}
            variant={id === tab && !isHelp ? 'primary' : 'secondary'}
            onPress={() => setPane($, { tab: id })}
          />
        ))}
        <Button
          key="help"
          label="?"
          hotkey="?"
          variant={isHelp ? 'primary' : 'secondary'}
          onPress={() => setPane($, { tab, isHelp: !isHelp })}
        />
      </Box>
      <Box flexDirection="column" overflowY="scroll">
        {body}
      </Box>
      <Box marginTop={1}>
        <Text dimColor wrap="truncate">
          {!e.props.isFocused
            ? 'click here or press ctrl+x tab for keys'
            : one || isHelp
              ? '↑↓ scroll · esc back'
              : 'j k move · enter open · ← → tabs · ? keys · esc close'}
        </Text>
      </Box>
    </Box>
  )
}
