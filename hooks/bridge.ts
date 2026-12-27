import type { EngineInterface } from 'claude-code'

export const TOOL = 'Code'

declare module 'claude-code' {
  interface BuiltinToolInputs {
    Code: { code: string; timeout?: number; reset?: boolean }
  }
}

export type ToolRequest = {
  type: 'call'
  id: number
  tool: string
  input: Record<string, unknown>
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
  agentId: string | undefined,
  signal: AbortSignal,
): Promise<ToolReply> {
  const reserved = RESERVED.filter(key => key in input)

  if (tool === TOOL) return { error: 'a cell cannot start another cell' }
  if (reserved.length > 0)
    return { error: `not an argument of the tool: ${reserved.join(', ')}` }

  const ran = await $.agent.call({ tool, input, agentId }, { signal })

  if (ran.deny !== undefined) return { error: ran.deny }
  if (ran.isError) return { error: ran.text ?? 'the tool failed' }
  return { text: ran.text, data: ran.result }
}
