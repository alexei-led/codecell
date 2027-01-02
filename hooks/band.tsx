import type { EngineInterface, RenderInput } from 'claude-code'
import {
  activityOf,
  clearProblem,
  publish,
  readView,
  setCollapsed,
  waitsOf,
} from './live'
import { openPane } from './pane'

/** The row by the prompt: a dialog, a problem, a long call or a job. Else nothing. */
export async function drawBand($: EngineInterface, e: RenderInput<'AbovePrompt'>) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const shown = await readView($)
  const { ended } = shown
  const waits = waitsOf(shown)
  // A dialog that is open comes before what went wrong earlier.
  const problem = waits ? undefined : shown.problem
  const activity = activityOf(shown, e.props.bodyColumns - 8)

  setCollapsed(e.props.isCollapsed)
  if (e.props.hasSurvey || !(problem || activity || ended)) return undefined

  return (
    <Box gap={2}>
      <Button
        key="line"
        plain
        label="Code: what runs"
        onPress={() => openPane($, problem?.callId)}
      >
        {problem ? (
          <Text color={problem.isWarning ? 'warning' : 'error'} wrap="truncate-end">
            {problem.isWarning ? '⚠' : '✗'} {problem.text}
          </Text>
        ) : activity ? (
          <Text wrap="truncate-end">
            <Text color={waits ? 'warning' : 'suggestion'}>{waits ? '⏸' : '●'}</Text>{' '}
            {activity}
          </Text>
        ) : (
          <Text dimColor wrap="truncate-end">
            ○ {ended}
          </Text>
        )}
      </Button>
      {problem && (
        <Button
          key="dismiss"
          label="dismiss"
          dimColor
          onPress={async () => {
            clearProblem()
            await publish($)
          }}
        />
      )}
    </Box>
  )
}
