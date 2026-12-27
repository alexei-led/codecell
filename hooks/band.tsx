import type { EngineInterface, RenderInput } from 'claude-code'
import { activityOf, clearProblem, publish, readView, setCollapsed } from './live'
import { openPane } from './pane'

/** The row by the prompt: a problem, a long call or a job. Else nothing. */
export async function drawBand($: EngineInterface, e: RenderInput<'AbovePrompt'>) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const shown = await readView($)
  const { problem, ended, cell } = shown
  const activity = activityOf(shown)

  setCollapsed(e.props.isCollapsed)
  if (e.props.hasSurvey || !(problem || activity || ended)) return undefined

  const open = () => openPane($, 'home')

  return (
    <Box gap={2}>
      <Button key="line" plain label="Code: what runs" onPress={open}>
        {problem ? (
          <Text color="error">✗ {problem.text}</Text>
        ) : activity ? (
          <Text>
            <Text color={cell ? 'warning' : 'suggestion'}>●</Text> {activity}
          </Text>
        ) : (
          <Text dimColor>○ {ended}</Text>
        )}
      </Button>
      <Button key="open" label="Code" onPress={open} />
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
