import type { EngineInterface, PluginOptions, RenderInput } from 'claude-code'
import { stopJob } from './jobs'
import type { Limits } from './limits'
import { clock, publish, readView, short } from './live'
import { resetMain, stopMain } from './pool'
import { amount, factsOf, plural } from './rows'

export const PANE = 'code-tool'

export function openPane($: EngineInterface) {
  return $.ui.open({
    id: PANE,
    title: 'Code',
    focus: true,
    closeOnEscape: true,
    rows: 22,
    columns: 52,
  })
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

export async function drawPane(
  $: EngineInterface,
  e: RenderInput<'Pane'>,
  options: PluginOptions,
  limits: Limits,
) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const { now, cell, jobs, idle, session, recent, isSandboxed } = await readView($)
  const width = Math.max(24, e.props.bodyColumns)
  const heading = (title: string) => (
    <Text dimColor>{`── ${title} `.padEnd(width - 1, '─')}</Text>
  )
  const total = session.code + session.bash
  const trouble = [
    session.failed > 0 && `${session.failed} failed`,
    session.refused > 0 && `${session.refused} refused`,
  ].filter(Boolean)

  return (
    <Box flexDirection="column">
      {heading('now')}
      {cell && (
        <Box gap={1}>
          <Text color="warning">●</Text>
          <Text>
            {short(cell.language)} running {clock(now - cell.startedAt)}
          </Text>
          <Text dimColor>{plural(cell.calls, 'call')}</Text>
          <Button key="stop" label="stop" hotkey="s" onPress={() => stopMain($)} />
        </Box>
      )}
      {jobs.map((job, i) => (
        <Box flexDirection="column">
          <Box gap={1}>
            <Text color="suggestion">●</Text>
            <Text>
              {short(job.language)} {job.id} {clock(now - job.startedAt)}
            </Text>
            <Button
              key={`stop-${job.id}`}
              label={i < 9 ? `${i + 1} stop` : 'stop'}
              hotkey={i < 9 ? String(i + 1) : undefined}
              onPress={() => stopJob($, job.id, true)}
            />
            <Button
              key={`copy-${job.id}`}
              label="copy output path"
              dimColor
              onPress={press =>
                $.ui.copy({ text: job.output ?? '', surface: press.surface })
              }
            />
          </Box>
          <Text dimColor wrap="truncate">
            {'  '}
            {job.title}
          </Text>
        </Box>
      ))}
      {!cell && jobs.length === 0 && <Text dimColor>nothing running</Text>}
      {idle.length > 0 && (
        <Box gap={1}>
          <Text dimColor>○ {idle.map(short).join(', ')} idle, variables kept</Text>
          <Button
            key="reset"
            label="reset"
            hotkey="r"
            dimColor
            onPress={() => reset($)}
          />
        </Box>
      )}

      {heading('this session')}
      <Text>
        Code {session.code} Bash {session.bash}
        {total > 0 && (
          <Text dimColor>
            {'  '}(Code share {Math.round((100 * session.code) / total)}%)
          </Text>
        )}
      </Text>
      <Text>
        {amount(session.keptChars)} chars stayed in the code
        <Text dimColor> (most it can have saved)</Text>
      </Text>
      <Text>
        {trouble.length > 0 && <Text color="error">{trouble.join('  ')} </Text>}
        <Text dimColor>{Math.round(session.waitMs / 1000)} s waiting for checks</Text>
      </Text>

      {heading('last calls')}
      {recent.length === 0 && <Text dimColor>none yet</Text>}
      {recent.map(call => (
        <Text wrap="truncate">
          <Text color={call.outcome === 'ok' ? 'success' : 'error'}>
            {call.outcome === 'ok' ? '✓' : '✗'}
          </Text>{' '}
          {time(call.at)} <Text dimColor>{factsOf(call)}</Text>
        </Text>
      ))}

      {heading('setup')}
      <Text>
        {isSandboxed ? 'sandbox on' : <Text color="warning">no sandbox</Text>} · steering{' '}
        {String(options.steer)}
      </Text>
      <Text>
        limits {limits.timeout} s, asked {limits.maxTimeout} s, background{' '}
        {limits.backgroundTimeout} s
      </Text>
      <Text dimColor>change in /config (restarts the interpreters)</Text>
      <Text> </Text>
      <Text dimColor>
        {e.props.isFocused
          ? 's stop · 1-9 stop job · r reset · esc close'
          : 'ctrl+x tab for keys'}
      </Text>
    </Box>
  )
}
