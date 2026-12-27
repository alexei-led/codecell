import type { PluginOptions } from 'claude-code'
import { TOOL } from './tool'

export type Steer = 'deny' | 'hint' | 'off'

/** What a value of the `use` option says to the model. */
export type Level = {
  /** In the tool's own text: when to use it. */
  when: string
  /** In the system prompt, and on the Bash tool. */
  steering?: { prompt: string; note: string }
  /** What `steer` comes to when it is `auto`. */
  steer: Steer
}

const LEVELS: Record<string, Level> & { balanced: Level } = {
  low: {
    when: 'Reach for this only when Bash and the built-in tools do a step badly: when you must compute over data, or keep it in variables for later calls. For commands, reading, searching and editing, use Bash, Read and Edit.',
    steer: 'off',
  },
  balanced: {
    when: 'Use this when code saves turns or context: to loop, parse, count or join, to make many similar calls at once, or to make several edits and run their check in one go. Run plain commands, also a few chained with &&, in Bash; read files that you need to see whole with Read; make a single change with Edit. Do the whole step in one call and print only what you need.',
    steering: {
      prompt: `Use the ${TOOL} tool when a step needs a loop, parsing, counting, joining or many similar calls, would print far more than you need, or is several edits and their check: do it in one call and print only the answer. Use Bash for plain commands, Read for files you need to see, and Edit for a single change.`,
      note: `Plain commands belong here. For a step that loops, parses, counts or joins, use ${TOOL}, if you have that tool.`,
    },
    steer: 'hint',
  },
  high: {
    when: 'Use this instead of Bash when a step needs a loop, parsing, filtering, counting, joining sources, or several commands that depend on each other. Do the whole step in one call and print only what you need to read. Use Bash for a single plain command, such as git status or a test run.',
    steering: {
      prompt: `Prefer the ${TOOL} tool to Bash whenever a step takes more than one plain command: a loop, a pipeline that parses or counts, an inline script, or commands that depend on each other. Write the whole step as code in one ${TOOL} call and print only the answer.`,
      note: `Use this tool for a single plain command, such as git, a build or a test run. For loops, parsing, filtering, counting or several dependent commands, use ${TOOL} instead, if you have that tool.`,
    },
    steer: 'deny',
  },
  max: {
    when: 'Do your work through this tool: run shell commands with bash(), and read and search files with code. Gather several steps into one call and print only what you need to read.',
    steering: {
      prompt: `Prefer the ${TOOL} tool to Bash, Read, Grep and Glob for every step that reads, searches or runs anything. Gather several steps into one ${TOOL} call and print only the answer.`,
      note: `If you have the ${TOOL} tool and its calls are not refused, do not use this one: run commands with bash() inside it.`,
    },
    steer: 'deny',
  },
}

export const readLevel = ({ use }: PluginOptions): Level =>
  LEVELS[String(use)] ?? LEVELS.balanced

/** What happens to inline code in Bash: the `steer` option, else what the level says. */
export const readSteer = (options: PluginOptions): Steer =>
  options.steer === 'deny' || options.steer === 'hint' || options.steer === 'off'
    ? options.steer
    : readLevel(options).steer
