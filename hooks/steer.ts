/** What a Bash command should have been: inline Python, or a script of some kind. */
export type Advice = 'use-python' | 'could-be-python'

const INLINE = String.raw`python3?\s+(?:-[A-Za-z]+\s+)*(?:-[A-Za-z]*c\s|-?\s*<<)`
const INLINE_PYTHON = new RegExp(String.raw`(?:^|[\n;&|(])\s*${INLINE}`)
// First in the command only: after a cd it is another project's environment.
const PROJECT_PYTHON = new RegExp(String.raw`^\s*(?:uv run |\.venv/bin/)${INLINE}`)
const SHELL_LOOP = /(?:^|[\n;&|(])\s*(?:for|while|until)\s[\s\S]*?[\n;]\s*do\s/
const TEXT_TOOL = /\|\s*(?:awk|sed|jq|cut|sort|uniq|tr|xargs|grep|rg|head|wc)\b/g

export function steer(command: string): Advice | undefined {
  if (INLINE_PYTHON.test(command) || PROJECT_PYTHON.test(command))
    return 'use-python'
  if (SHELL_LOOP.test(command)) return 'could-be-python'
  if ((command.match(TEXT_TOOL) ?? []).length >= 3) return 'could-be-python'
  return undefined
}
