import type { Elements, EngineInterface, RenderSurface } from 'claude-code'
import type { Call, View } from '../types'
import { reset } from './actions'
import { editLine, factsOf, refusedOf, warningOf } from './card'
import { stopJob } from './jobs'
import { textOf, waitsOf } from './live'
import { stopMain } from './pool'
import { clock, cut, ENDINGS, linesOf, markOf, plural, short, time, took } from './text'

/** What a screen draws from, and what its buttons do. */
export type Screen = {
  kit: Elements[RenderSurface]
  /** Cells across the pane's body. */
  width: number
  view: View
  /** Registers an item that j and k walk, and returns its key. */
  item: (key: string) => string
  show: (callId: string) => () => Promise<void>
  back: () => Promise<void>
}

/** Below this, labels get shorter. */
const NARROW = 56

/** The running call and the background jobs, each with its stop. */
export function running($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    width,
    view,
    item,
  } = screen
  const { now, cell, jobs } = view

  if (!cell && jobs.length === 0) return undefined

  const waits = waitsOf(view)
  const isAsking = cell?.callSince !== undefined
  const doing =
    cell &&
    [
      isAsking && waits ? `waits for you: ${waits}` : cell.last,
      cell.calls > 0 &&
        `${plural(cell.calls, 'call')}${cell.failed ? `, ${cell.failed} failed` : ''}`,
    ]
      .filter(Boolean)
      .join(' · ')

  return (
    <Box flexDirection="column">
      <Text> </Text>
      <Text bold>RUNNING</Text>
      {cell && (
        <Box flexDirection="column">
          <Box justifyContent="space-between" gap={1}>
            <Text wrap="truncate">
              <Text color={isAsking && waits ? 'warning' : 'suggestion'}>
                {isAsking && waits ? '⏸' : '●'}
              </Text>{' '}
              <Text dimColor>{short(cell.language).padEnd(5)}</Text>
              {cell.title}
            </Text>
            <Box flexShrink={0} gap={1}>
              <Text dimColor>
                {clock(cell.codeMs ?? 0)}/{cell.limit}s
              </Text>
              <Button
                key={item('stop')}
                label="stop"
                hotkey="s"
                onPress={() => stopMain($)}
              />
            </Box>
          </Box>
          {doing && (
            <Text
              color={isAsking && waits ? 'warning' : undefined}
              dimColor={!(isAsking && waits)}
              wrap="truncate"
            >
              {'       '}
              {doing}
            </Text>
          )}
        </Box>
      )}
      {jobs.map((job, i) => (
        <Box justifyContent="space-between" gap={1}>
          <Text wrap="truncate">
            <Text color="suggestion">●</Text> <Text dimColor>{job.id.padEnd(5)}</Text>
            {job.title}
          </Text>
          <Box flexShrink={0} gap={1}>
            <Text dimColor>{clock(now - job.startedAt)}</Text>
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
      {waits && !isAsking && (
        <Text color="warning" wrap="truncate">
          {'       '}waits for you: {waits}
        </Text>
      )}
    </Box>
  )
}

/** What a row of the list says of a call at its right. */
function sideOf({ outcome, error, note, edited = [], runMs }: Call) {
  if (outcome === 'error') return error ?? ENDINGS.error!
  if (outcome !== 'ok') return ENDINGS[outcome]!
  if (note) return `refused: ${note}`
  return [edited.length > 0 && plural(edited.length, 'file'), took(runMs)]
    .filter(Boolean)
    .join('  ')
}

function callRow(screen: Screen, call: Call, isNewest: boolean) {
  const {
    kit: { Button, Text },
    width,
    item,
    show,
  } = screen
  const mark = markOf(call)
  const start = ` ${time(call.at)} `
  const end = cut(sideOf(call), Math.floor(width * 0.4))
  const room = Math.max(8, width - start.length - end.length - 4)

  return (
    <Button
      key={item(`call-${call.id}`)}
      plain
      label={call.title || 'call'}
      // `/codecell`, then Enter, shows the newest call.
      autoFocus={isNewest || undefined}
      onPress={show(call.id)}
    >
      <Text color={mark.color}>{mark.symbol}</Text>
      <Text dimColor>{start}</Text>
      {cut(call.title, room).padEnd(room)}
      <Text dimColor>{`  ${end}`}</Text>
    </Button>
  )
}

/** The kept calls, and the interpreters that hold variables. */
export function calls($: EngineInterface, screen: Screen) {
  const {
    kit: { Box, Button, Text },
    view,
    item,
  } = screen
  const { recent, idle } = view

  return (
    <Box flexDirection="column">
      <Text> </Text>
      <Box justifyContent="space-between" gap={2}>
        <Text>
          <Text bold>CALLS</Text>
          {recent.length > 0 && <Text dimColor> ({recent.length} kept)</Text>}
        </Text>
        {idle.length > 0 && (
          <Box flexShrink={0} gap={1}>
            <Text dimColor>○ {idle.map(short).join(', ')} idle</Text>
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
      </Box>
      {recent.length === 0 && (
        <Text dimColor>
          No calls yet. Ask Claude to use <Text color="claude">Code</Text>.
        </Text>
      )}
      {recent.map((call, i) => callRow(screen, call, i === 0))}
    </Box>
  )
}

export function oneCall($: EngineInterface, screen: Screen, call: Call) {
  const { kit, width, item, back } = screen
  const { Box, Button, Code, Text } = kit
  const text = textOf(call.id)
  const mark = markOf(call)
  const refused = refusedOf(call)
  const warning = warningOf(call)

  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text color={mark.color}>{mark.symbol}</Text> {call.title}
      </Text>
      <Text dimColor wrap="truncate">
        {`  ${time(call.at)} · ${short(call.language)} · ${factsOf(call)}`}
      </Text>
      {refused && <Text color="warning">{`  ${refused}`}</Text>}
      {warning && <Text color="warning">{`  ${warning}`}</Text>}
      {(call.edited ?? []).map(edit => editLine(kit, edit))}
      <Box gap={1}>
        <Button key={item('back')} label="‹ back" hotkey="b" autoFocus onPress={back} />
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
