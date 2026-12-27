import { TOOL } from './tool'

/** What a Bash command should have been: inline code, or a script of some kind. */
export type Advice = 'use-python' | 'use-ts' | 'could-be-code'

const PYTHON = String.raw`python3?\s+(?:-[A-Za-z]+\s+)*(?:-[A-Za-z]*c\s|-?\s*<<)`
const JS = String.raw`(?:node|bun|tsx)\s+(?:--?[\w=-]+\s+)*(?:-e|--eval|-p|--print|-pe)\s`
const START = String.raw`(?:^|[\n;&|(])\s*`
const INLINE_PYTHON = new RegExp(START + PYTHON)
const INLINE_JS = new RegExp(START + JS)
// First in the command only: after a cd it is another project's environment.
const PROJECT_PYTHON = new RegExp(String.raw`^\s*(?:uv run |\.venv/bin/)${PYTHON}`)
const SHELL_LOOP = /(?:^|[\n;&|(])\s*(?:for|while|until)\s[\s\S]*?[\n;]\s*do\s/
const TEXT_TOOL = /\|\s*(?:awk|sed|jq|cut|sort|uniq|tr|xargs|grep|rg|head|wc)\b/g

export function steer(command: string): Advice | undefined {
  if (INLINE_PYTHON.test(command) || PROJECT_PYTHON.test(command)) return 'use-python'
  if (INLINE_JS.test(command)) return 'use-ts'
  if (SHELL_LOOP.test(command)) return 'could-be-code'
  if ((command.match(TEXT_TOOL) ?? []).length >= 3) return 'could-be-code'
  return undefined
}

export const PROMPT = `Prefer the ${TOOL} tool to Bash whenever a step takes more than one plain command: a loop, a pipeline that parses or counts, an inline script, or commands that depend on each other. Write the whole step as code in one ${TOOL} call and print only the answer.`

export const BASH_NOTE = `Use this tool for a single plain command, such as git, a build or a test run. For loops, parsing, filtering, counting or several dependent commands, use ${TOOL} instead, if you have that tool.`
