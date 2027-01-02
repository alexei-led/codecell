import {
  atom,
  type Elements,
  type EngineInterface,
  memberOf,
  type RenderInput,
  type RenderSurface,
  read,
  update,
} from 'claude-code'
import type { Call, Edit } from '../types'
import { type Change, isLong, readCall, readView, textOf } from './live'
import {
  clock,
  cut,
  ENDINGS,
  failureOf,
  linesOf,
  markOf,
  plural,
  short,
  titleOf,
  took,
} from './text'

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

// What a folded card shows.
const RUNNING_LINES = 3
const OUTPUT_LINES = 3
const FILES = 8
const TOOLS = 3
// A drawing has a limit in characters, and one line of output can pass it alone.
const LINE_CHARS = 500
const amount = (chars: number) =>
  chars < 1000 ? String(chars) : `${Math.round(chars / 1000)}k`

// Lines of diff in a folded card, and in an open one.
const DIFF_LINES = 12
const DIFF_LINES_OPEN = 200

/**
 * The changes a card draws: folded, all of them or none; open, as many as fit. A diff
 * cut in the middle does not draw, so each is whole.
 */
export function fitting(changes: Change[], isOpen: boolean) {
  let room = isOpen ? DIFF_LINES_OPEN : DIFF_LINES

  if (!isOpen)
    return changes.reduce((sum, { lines }) => sum + lines, 0) <= room ? changes : []
  return changes.filter(({ lines }) => {
    if (lines > room) return false
    room -= lines
    return true
  })
}

/** What the user should not miss: the code hides the flag that asks for it. */
export const warningOf = ({ unsandboxed = 0 }: Call) =>
  unsandboxed > 0
    ? `⚠ ${plural(unsandboxed, 'command')} asked to run outside the sandbox`
    : undefined

export const refusedOf = ({ note, refusals = 1 }: Call) =>
  note && `⚠ refused: ${note}${refusals > 1 ? `, and ${refusals - 1} more` : ''}`

/** In auto mode, whose check let the code's calls run: `2 allowed with the code` */
const reviewOf = ({ covered = 0, checked = 0 }: Call) =>
  [
    covered > 0 && `${covered} allowed with the code`,
    checked > 0 && `${checked} checked separately`,
  ]
    .filter(Boolean)
    .join(', ')

const failedOf = ({ calls, failed = 0 }: Call) =>
  failed > 0 ? `${failed} of ${plural(calls, 'call')} failed` : undefined

/** `27 calls: Read 11, Edit 9, Bash 5, +2`, or how many of them failed. */
function callsOf(call: Call) {
  const tools = Object.entries(call.tools ?? {}).sort(([, a], [, b]) => b - a)
  const named = tools.slice(0, TOOLS).map(([tool, count]) => `${tool} ${count}`)
  const more = tools.length - named.length

  if (failedOf(call)) return failedOf(call)
  if (call.calls === 0) return undefined
  return `${plural(call.calls, 'call')}: ${named.join(', ')}${more > 0 ? `, +${more}` : ''}`
}

/** `job1 · 0.8s · 2 calls · 38k chars stayed in the code` */
export const factsOf = (call: Call) =>
  [
    call.jobId,
    ENDINGS[call.outcome],
    call.runMs > 0 && took(call.runMs),
    failedOf(call) ?? (call.calls > 0 && plural(call.calls, 'call')),
    reviewOf(call),
    call.keptChars >= 1000 && `${amount(call.keptChars)} chars stayed in the code`,
  ]
    .filter(Boolean)
    .join(' · ')

/** `M hooks/limits.ts +4 -4`, and `A` for a new file. */
export function editLine(
  { Text }: Elements[RenderSurface],
  { file, added, removed, isNew }: Edit,
) {
  return (
    <Text wrap="truncate-middle">
      <Text bold>{isNew ? 'A' : 'M'}</Text> {file}
      {!isNew && <Text color="success"> +{added}</Text>}
      {!isNew && <Text color="error"> -{removed}</Text>}
    </Text>
  )
}

/** One call in a box: what it does, then what came of it. A click opens the rest. */
export async function drawCall($: EngineInterface, e: RenderInput<'ToolUse'>) {
  const kit = $.ui.resolve(e)
  const { Box, Button, Code, Text } = kit
  const { isErrored, isExpanded, isInterrupted, output, tool_use_id: id } = e.props
  const input = e.props.input as Record<string, unknown>
  // The model can send another type, which the call's hook refuses.
  const code = typeof input.code === 'string' ? input.code : ''
  const title = typeof input.title === 'string' ? input.title : undefined
  const language = input.language === 'ts' ? 'ts' : 'python'
  // `isRunning` is false while this mod's tool.call hook holds the call.
  const isRunning = output === undefined && !isErrored
  const live = isRunning ? await readView($) : undefined
  const cell =
    live?.cell?.id === id && (isLong(live) || live.waits) ? live.cell : undefined
  const waits = cell?.callSince === undefined ? undefined : live?.waits
  const call = isRunning ? null : await readCall($, id)
  const ended =
    call?.outcome ?? (isInterrupted ? 'interrupted' : isErrored ? 'error' : 'ok')
  const outcome = ended === 'ok' && isErrored ? 'error' : ended
  const mark = !isRunning
    ? markOf({ outcome, note: call?.note })
    : waits
      ? ({ symbol: '⏸', color: 'warning' } as const)
      : ({ symbol: '●', color: 'suggestion' } as const)
  const isFailed = mark.symbol === '✗'

  const source = linesOf(code)
  const printed = typeof output === 'string' ? linesOf(output) : []
  // The terminal reports clicks in fullscreen only.
  const canClick = e.surface !== 'terminal' || e.viewport?.isFullscreen === true
  const ownOpened = memberOf(opened, { requestId: id })
  const isOpen = (await read($, ownOpened)) ?? (await isAllShown($, isExpanded, canClick))
  // A fold that hides one line costs the row it saves.
  const startOfCode = source.length <= RUNNING_LINES + 1 ? source.length : RUNNING_LINES
  const count = isOpen ? source.length : isRunning ? startOfCode : 0

  const failure =
    isFailed && !isOpen ? failureOf(printed.join('\n'), language, code) : undefined
  // The error where one reads as such, else the end of a failure and the start of the rest.
  const preview = isOpen
    ? []
    : failure?.error
      ? []
      : failure
        ? failure.lines.slice(-OUTPUT_LINES)
        : printed.slice(0, OUTPUT_LINES)
  const hidden = printed.length - preview.length

  const edited = call?.edited ?? []
  const files = isOpen ? edited : edited.slice(0, FILES)
  const changes = isRunning ? [] : (textOf(id)?.changes ?? [])
  const drawn = fitting(changes, isOpen)
  const undrawn = changes.length - drawn.length

  const now = live?.now ?? 0
  const side = cell
    ? `${short(language)} ${clock(cell.codeMs ?? 0)} / ${cell.limit}s`
    : [
        short(language),
        call?.jobId ?? (input.background === true && 'background'),
        outcome !== 'error' && ENDINGS[outcome],
        call && call.runMs > 0 && took(call.runMs),
      ]
        .filter(Boolean)
        .join(' ')
  const doing =
    cell &&
    [
      waits
        ? undefined
        : cell.callSince !== undefined
          ? `now  ${cell.last} · ${clock(now - cell.callSince)}`
          : cell.last && `last  ${cell.last}`,
      cell.calls > 0 &&
        `${plural(cell.calls, 'call')}${cell.failed ? `, ${cell.failed} failed` : ''}`,
    ]
      .filter(Boolean)
      .join(' · ')

  // The one line that says what a folded card holds back.
  const folded = isRunning
    ? source.length > count && `${plural(source.length - count, 'more line')}`
    : (failure?.error
        ? [
            printed.length > 0 &&
              `${failure.isTrace ? 'traceback' : 'output'}, ${plural(printed.length, 'line')}`,
            source.length > 0 && `code, ${plural(source.length, 'line')}`,
            edited.length > files.length &&
              plural(edited.length - files.length, 'more file'),
          ]
        : [
            hidden > 0
              ? plural(hidden, 'more line')
              : preview.some(line => line.length > LINE_CHARS) && 'more',
            source.length > 0 && `${plural(source.length, 'line')} of code`,
            edited.length > files.length &&
              plural(edited.length - files.length, 'more file'),
            call && callsOf(call),
          ]
      )
        .filter(Boolean)
        .join(' · ')
  const label = isOpen
    ? canClick && (isRunning ? source.length > startOfCode : true) && '▾ show less'
    : folded && cut(`▸ ${folded}`, (e.viewport?.columns ?? 80) - (canClick ? 6 : 15))

  const refused = call && refusedOf(call)
  const warning = call && warningOf(call)
  const facts = isOpen && call && factsOf(call)

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={isFailed ? 'error' : 'subtle'}
      paddingX={1}
    >
      <Box justifyContent="space-between" gap={2}>
        <Text wrap="truncate">
          <Text color={mark.color}>{mark.symbol}</Text> <Text bold>Code</Text>{' '}
          {titleOf(title, code)}
        </Text>
        <Box flexShrink={0}>
          <Text dimColor>{side}</Text>
        </Box>
      </Box>
      {count > 0 && (
        <Code
          source={source.slice(0, count).join('\n')}
          language={language === 'ts' ? 'typescript' : 'python'}
          startLine={1}
          wrap={isOpen ? 'wrap' : 'truncate-end'}
        />
      )}
      {isOpen && printed.length > 0 && <Text> </Text>}
      {isOpen && printed.length > 0 && <Text>{printed.join('\n')}</Text>}
      {failure?.error && <Text color="error">{cut(failure.error, LINE_CHARS)}</Text>}
      {failure?.tail && <Text wrap="truncate-end">{cut(failure.tail, LINE_CHARS)}</Text>}
      {failure?.error && failure.source && (
        <Text wrap="truncate-end">
          <Text dimColor>{failure.line ? `at line ${failure.line}` : 'at'}</Text>
          {'  '}
          {cut(failure.source, LINE_CHARS)}
        </Text>
      )}
      {/* A job's card has only that it started: its error is from its end. */}
      {failure && !failure.error && call?.jobId && call.error && (
        <Text color="error">{call.error}</Text>
      )}
      {preview.map(line => (
        <Text wrap="truncate-end">{line.slice(0, LINE_CHARS)}</Text>
      ))}
      {files.map(edit => (
        <Box flexDirection="column">
          {editLine(kit, edit)}
          {drawn
            .filter(({ file }) => file === edit.file)
            .map(({ file, diff }) => (
              <Code source={diff} format="diff" path={file} wrap="truncate-end" />
            ))}
        </Box>
      ))}
      {isOpen && undrawn > 0 && (
        <Text dimColor>{plural(undrawn, 'more change')}: see git diff</Text>
      )}
      {facts && <Text dimColor>{facts}</Text>}
      {waits && (
        <Text color="warning" wrap="truncate-end">
          waits for you: {waits}
        </Text>
      )}
      {doing && (
        <Text dimColor wrap="truncate-end">
          {doing}
        </Text>
      )}
      {refused && <Text color="warning">{refused}</Text>}
      {warning && <Text color="warning">{warning}</Text>}
      {label &&
        (canClick ? (
          <Button
            key="more"
            plain
            dimColor
            label={label}
            onPress={() => update($, ownOpened, () => !isOpen)}
          />
        ) : (
          <Text dimColor>{label} (ctrl+o)</Text>
        ))}
    </Box>
  )
}
