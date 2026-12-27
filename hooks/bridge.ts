import type { EngineInterface } from 'claude-code'
import { listJobs, stopJob } from './jobs'
import type { Kernel, ToolRequest } from './kernel'

export const TOOL = 'Code'

declare module 'claude-code' {
  interface BuiltinToolInputs {
    Code: {
      title?: string
      code: string
      language?: 'python' | 'ts'
      timeout?: number
      background?: boolean
      reset?: boolean
    }
  }
}

/** The call in a few words, for the user: the tool and what it is about. */
function brief(tool: string, input: Record<string, unknown>) {
  const about = String(input.command ?? input.file_path ?? input.path ?? '')
  const word = tool === 'Bash' ? about.trim().split(/\s+/)[0] : about.split('/').at(-1)

  return word ? `${tool} ${word.slice(0, 30)}` : tool
}

export type ToolReply = { text?: string; data?: unknown } | { error: string }

// Not a tool's own arguments: `consent` would speak for the user.
const RESERVED = ['tool', 'tool_use_id', 'agentId', 'consent', 'requestMeta']

/**
 * Runs one tool call for a cell, as the agent's own: deny rules, the dialog and
 * auto mode's classifier hold. `$.tool.call` would skip all three.
 */
export async function runTool(
  $: EngineInterface,
  { tool, input }: ToolRequest,
  { agentId, tally }: Kernel,
  signal: AbortSignal,
): Promise<ToolReply> {
  const reserved = RESERVED.filter(key => key in input)

  if (tool === TOOL) return { error: 'a cell cannot start another cell' }
  if (tool === '@jobs')
    return {
      data: listJobs().map(({ startedAt, ...job }) => ({
        ...job,
        seconds: Math.round((Date.now() - startedAt) / 1000),
      })),
    }
  if (tool === '@stop')
    return (await stopJob($, String(input.id)))
      ? { text: `stopping ${input.id}; a message brings its output` }
      : { error: `no job ${input.id} is running` }
  if (reserved.length > 0)
    return { error: `not an argument of the tool: ${reserved.join(', ')}` }

  const startedAt = Date.now()

  tally.last = brief(tool, input)
  tally.calls[tool] = (tally.calls[tool] ?? 0) + 1

  const ran = await $.agent.call({ tool, input, agentId }, { signal })

  tally.ms += Date.now() - startedAt
  if (ran.deny !== undefined) {
    if (!signal.aborted) tally.refused = brief(tool, input)
    return { error: ran.deny }
  }
  if (ran.isError) return { error: ran.text ?? 'the tool failed' }

  // Set when the text is only the start of a long output; the kernel reads the rest.
  const { persistedOutputSize } = (ran.result ?? {}) as { persistedOutputSize?: number }

  tally.chars += persistedOutputSize ?? ran.text?.length ?? 0
  return { text: ran.text, data: ran.result }
}
