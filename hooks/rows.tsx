import type { EngineInterface, RenderInput } from 'claude-code'
import type { Call } from '../types'
import { TOOL } from './bridge'
import { clock, isLong, readCall, readView, short } from './live'

const SHOWN_LINES = 12
// Tab and newline are the only control characters a drawing takes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

export const amount = (chars: number) =>
  chars < 1000 ? String(chars) : `${Math.round(chars / 1000)}k`

export const ENDINGS: Record<string, string> = {
  error: 'failed',
  timeout: 'timed out',
  interrupted: 'stopped',
  crashed: 'crashed',
  denied: 'refused',
}

/** `py · 0.8 s · 2 calls · 38k chars stayed in the code` */
export const factsOf = (call: Call) =>
  [
    short(call.language),
    ENDINGS[call.outcome],
    call.runMs > 0 && `${(call.runMs / 1000).toFixed(1)} s`,
    call.calls > 0 && plural(call.calls, 'call'),
    call.keptChars >= 1000 && `${amount(call.keptChars)} chars stayed in the code`,
    call.note && `refused: ${call.note}`,
  ]
    .filter(Boolean)
    .join(' · ')

function cut(text: string, isExpanded?: boolean) {
  const lines = text.replace(CONTROL, '').trimEnd().split('\n')
  const shown = isExpanded ? lines : lines.slice(0, SHOWN_LINES)

  return { text: shown.join('\n'), hidden: lines.length - shown.length }
}

/** The call as code in place of its JSON, with a line while it runs. */
export async function drawCall($: EngineInterface, e: RenderInput<'ToolUse'>) {
  const { Box, Code, Text } = $.ui.resolve(e)
  const { isErrored, isExpanded, input, output, tool_use_id } = e.props
  // `isRunning` is false while this mod's tool.call hook holds the call.
  const isRunning = output === undefined && !isErrored
  const { code, language, background } = input as {
    code?: string
    language?: string
    background?: boolean
  }
  const kind = [language, background && 'background'].filter(Boolean)
  const source = cut(code ?? '', isExpanded)
  const color = isRunning ? undefined : isErrored ? 'error' : 'success'
  const live = isRunning ? await readView($) : undefined
  const cell =
    live && isLong(live) && live.cell?.id === tool_use_id ? live.cell : undefined

  return (
    <Box flexDirection="column">
      <Text>
        <Text color={color}>⏺</Text> <Text bold>{TOOL}</Text>
        {kind.length > 0 && <Text dimColor> {kind.join(' · ')}</Text>}
      </Text>
      <Box paddingLeft={2} flexDirection="column">
        <Code
          source={source.text}
          language={language === 'ts' ? 'typescript' : 'python'}
        />
        {source.hidden > 0 && <Text dimColor>… +{source.hidden} lines</Text>}
        {live && cell && (
          <Text dimColor>
            {[
              `⎿ running ${clock(live.now - cell.startedAt)}`,
              cell.calls > 0 && plural(cell.calls, 'call'),
              cell.last,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        )}
      </Box>
    </Box>
  )
}

/** The output, then one dim line of facts about the call. */
export async function drawResult(
  $: EngineInterface,
  e: RenderInput<'ToolResult'>,
  output: string,
) {
  const { Box, Text } = $.ui.resolve(e)
  const call = await readCall($, e.props.tool_use_id)
  const shown = cut(output, e.props.isExpanded)

  return (
    <Box paddingLeft={2} flexDirection="row">
      <Text dimColor>⎿ </Text>
      <Box flexDirection="column">
        <Text>{shown.text}</Text>
        {shown.hidden > 0 && <Text dimColor>… +{shown.hidden} lines</Text>}
        {call && <Text dimColor>{factsOf(call)}</Text>}
      </Box>
    </Box>
  )
}
