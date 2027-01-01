import {
  atom,
  type EngineInterface,
  memberOf,
  type RenderInput,
  read,
  update,
} from 'claude-code'
import type { Call } from '../types'
import { type Change, isLong, readCall, readView, textOf } from './live'
import { clock, ENDINGS, linesOf, plural, short, titleOf } from './text'

// Whether the user opened or closed a card. Null: neither.
const opened = atom({ plugin: 'codecell', key: 'opened' } as const, null)
let verbose: Promise<boolean> | undefined

/** Read at the first card: a resumed conversation is drawn before `session.start`. */
function readVerbose($: EngineInterface) {
  verbose ??= $.config.list().then(
    rows => rows.find(row => row.key === 'verbose')?.value === true,
    () => {
      verbose = undefined
      return false
    },
  )
  return verbose
}

export function forgetVerbose() {
  verbose = undefined
}

/**
 * Whether a card opens by itself, as for Ctrl+O. With `verbose` on, every row says that
 * it is expanded, which tells nothing where a click can open it.
 */
async function isAllShown(
  $: EngineInterface,
  isExpanded: boolean | undefined,
  canClick: boolean,
) {
  return isExpanded === true && !(canClick && (await readVerbose($)))
}

const RUNNING_LINES = 8
const OUTPUT_LINES = 12
// Longer lines wrap, so a folded output also has a limit in characters.
const OUTPUT_CHARS = 1200
const amount = (chars: number) =>
  chars < 1000 ? String(chars) : `${Math.round(chars / 1000)}k`

// Lines of diff in a folded card, and in an open one.
const DIFF_LINES = 24
const DIFF_LINES_OPEN = 200

/** The changes that fit. A diff cut in the middle does not draw, so each is whole. */
export function fitting(changes: Change[], isOpen: boolean) {
  let room = isOpen ? DIFF_LINES_OPEN : DIFF_LINES

  return changes.filter(({ lines }) => {
    if (lines > room) return false
    room -= lines
    return true
  })
}

const NAMED_FILES = 3

/** `edited a.ts, b.ts, c.ts +2` */
const editsOf = ({ edited = [] }: Call) => {
  const more = edited.length - NAMED_FILES

  return (
    edited.length > 0 &&
    `edited ${edited.slice(0, NAMED_FILES).join(', ')}${more > 0 ? ` +${more}` : ''}`
  )
}

/** What the user should not miss: the code hides the flag that asks for it. */
export const warningOf = ({ unsandboxed = 0 }: Call) =>
  unsandboxed > 0
    ? `⚠ ${plural(unsandboxed, 'command')} asked to run outside the sandbox`
    : undefined

/** In auto mode, whose check let the code's calls run: `2 allowed with the code` */
const reviewOf = ({ covered = 0, checked = 0 }: Call) =>
  [
    covered > 0 && `${covered} allowed with the code`,
    checked > 0 && `${checked} checked separately`,
  ]
    .filter(Boolean)
    .join(', ')

/** `0.8 s · 2 calls · edited a.ts · 38k chars stayed in the code` */
export const factsOf = (call: Call) =>
  [
    call.jobId,
    ENDINGS[call.outcome],
    call.runMs > 0 && `${(call.runMs / 1000).toFixed(1)} s`,
    call.calls > 0 && plural(call.calls, 'call'),
    reviewOf(call),
    editsOf(call),
    call.keptChars >= 1000 && `${amount(call.keptChars)} chars stayed in the code`,
    call.note && `refused: ${call.note}`,
  ]
    .filter(Boolean)
    .join(' · ')

type Shown = { from: number; count: number }

/**
 * The lines of code a card shows: the start while it runs, the failing line after a
 * failure in Python, else none. A TypeScript error quotes its line in the output.
 * Code of a few lines always shows.
 */
export function foldOf(
  lines: number,
  { isRunning, output }: { isRunning: boolean; output: string },
): Shown {
  const failed = Number(/"<cell \d+>", line (\d+)/.exec(output)?.[1] ?? 0)
  const count = isRunning ? RUNNING_LINES : failed > 0 ? 3 : 0

  if (lines <= Math.max(3, count + 1)) return { from: 0, count: lines }
  return { from: isRunning ? 0 : Math.max(0, failed - 2), count }
}

/** One call in a box: title, code, then output and facts when it ends. */
export async function drawCall($: EngineInterface, e: RenderInput<'ToolUse'>) {
  const { Box, Button, Code, Text } = $.ui.resolve(e)
  const { isErrored, isExpanded, output, tool_use_id: id } = e.props
  const input = e.props.input as Record<string, unknown>
  // The model can send another type, which the call's hook refuses.
  const code = typeof input.code === 'string' ? input.code : ''
  const title = typeof input.title === 'string' ? input.title : undefined
  // `isRunning` is false while this mod's tool.call hook holds the call.
  const isRunning = output === undefined && !isErrored
  const live = isRunning ? await readView($) : undefined
  const cell = live && isLong(live) && live.cell?.id === id ? live.cell : undefined
  const call = isRunning ? null : await readCall($, id)
  const isStopped = call?.outcome === 'interrupted'
  const isFailed = !isStopped && (isErrored || (call !== null && call.outcome !== 'ok'))
  const color = isRunning || isStopped ? undefined : isFailed ? 'error' : 'success'

  const source = linesOf(code)
  const printed = typeof output === 'string' ? linesOf(output) : []
  // The terminal reports clicks in fullscreen only.
  const canClick = e.surface !== 'terminal' || e.viewport?.isFullscreen === true
  const ownOpened = memberOf(opened, { requestId: id })
  const isOpen = (await read($, ownOpened)) ?? (await isAllShown($, isExpanded, canClick))
  const fold = foldOf(source.length, {
    isRunning,
    output: isFailed ? printed.join('\n') : '',
  })
  const { from, count } = isOpen ? { from: 0, count: source.length } : fold
  const hidden = source.length - count
  // The end of an error says what failed.
  const lines = isOpen
    ? printed
    : isFailed
      ? printed.slice(-OUTPUT_LINES)
      : printed.slice(0, OUTPUT_LINES)
  const cut = printed.length - lines.length
  const text = lines.join('\n')
  const shown = isOpen || isFailed ? text : text.slice(0, OUTPUT_CHARS)
  const more =
    cut > 0 ? plural(cut, 'more line') : shown.length < text.length ? 'more' : undefined

  const changes = isRunning ? [] : (textOf(id)?.changes ?? [])
  const drawn = fitting(changes, isOpen)
  const undrawn = changes.length - drawn.length

  const toggle = (key: string, label: string) =>
    canClick ? (
      <Button
        key={key}
        plain
        dimColor
        label={label}
        onPress={() => update($, ownOpened, () => !isOpen)}
      />
    ) : (
      <Text dimColor>{label} (ctrl+o)</Text>
    )
  const kind = [
    short(input.language === 'ts' ? 'ts' : 'python'),
    input.background && 'background',
    plural(source.length, 'line'),
  ]
  const facts = cell
    ? [
        `running ${clock((live?.now ?? 0) - cell.startedAt)}`,
        cell.calls > 0 && plural(cell.calls, 'call'),
        cell.last,
      ]
        .filter(Boolean)
        .join(' · ')
    : call && factsOf(call)
  const warning = call && warningOf(call)

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={isFailed ? 'error' : 'subtle'}
      paddingX={1}
    >
      <Box justifyContent="space-between" gap={2}>
        <Text wrap="truncate">
          <Text color={color}>⏺</Text> <Text bold>Code</Text> {titleOf(title, code)}
        </Text>
        <Box flexShrink={0}>
          <Text dimColor>{kind.filter(Boolean).join(' · ')}</Text>
        </Box>
      </Box>
      {count > 0 && (
        <Code
          source={source.slice(from, from + count).join('\n')}
          language={input.language === 'ts' ? 'typescript' : 'python'}
          startLine={from + 1}
          wrap={isOpen ? 'wrap' : 'truncate-end'}
        />
      )}
      {hidden > 0 &&
        toggle(
          'code',
          count > 0
            ? `▸ ${plural(hidden, 'more line')}`
            : `▸ show code, ${plural(hidden, 'line')}`,
        )}
      {isOpen && canClick && fold.count < source.length && toggle('code', '▾ show less')}
      {count > 0 && printed.length > 0 && <Text> </Text>}
      {isFailed && cut > 0 && toggle('output', `▸ ${plural(cut, 'line')} above`)}
      {printed.length > 0 && <Text>{shown}</Text>}
      {!isFailed && more && toggle('output', `▸ ${more}`)}
      {drawn.map(({ file, diff }, n) => (
        <Box flexDirection="column">
          {file !== drawn[n - 1]?.file && <Text dimColor>{file}</Text>}
          <Code source={diff} format="diff" path={file} wrap="truncate-end" />
        </Box>
      ))}
      {undrawn > 0 &&
        (isOpen ? (
          <Text dimColor>{plural(undrawn, 'more change')}: see git diff</Text>
        ) : (
          toggle('changes', `▸ ${plural(undrawn, 'more change')}`)
        ))}
      {warning && <Text color="warning">{warning}</Text>}
      {facts && <Text dimColor>{facts}</Text>}
    </Box>
  )
}
