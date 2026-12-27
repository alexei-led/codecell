import type { EngineInterface } from 'claude-code'
import { listJobs, stopJob } from './jobs'
import type { Kernel, ToolRequest } from './kernel'

export const TOOL = 'Code'

declare module 'claude-code' {
  interface BuiltinToolInputs {
    Code: {
      code: string
      language?: 'python' | 'ts'
      timeout?: number
      background?: boolean
      reset?: boolean
    }
  }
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
  if (tool === '@jobs') return { data: listJobs() }
  if (tool === '@stop') {
    const text = await stopJob($, input.id)

    return text ? { text } : { error: `no job ${input.id} is running` }
  }
  if (reserved.length > 0)
    return { error: `not an argument of the tool: ${reserved.join(', ')}` }

  const startedAt = Date.now()
  const ran = await $.agent.call({ tool, input, agentId }, { signal })

  tally.ms += Date.now() - startedAt
  tally.calls[tool] = (tally.calls[tool] ?? 0) + 1
  if (ran.deny !== undefined) return { error: ran.deny }
  if (ran.isError) return { error: ran.text ?? 'the tool failed' }
  tally.chars += ran.text?.length ?? 0
  return { text: ran.text, data: ran.result }
}
