/** The language of the inline code in a Bash command. */
export type Advice = 'use-python' | 'use-ts'

const PYTHON = String.raw`python3?\s+(?:-[A-Za-z]+\s+)*(?:-[A-Za-z]*c\s|-?\s*<<)`
const JS = String.raw`(?:node|bun|tsx)\s+(?:--?[\w=-]+\s+)*(?:-e|--eval|-p|--print|-pe)\s`
const FIRST = String.raw`^\s*`
const ANYWHERE = String.raw`(?:^|[\n;&|(])\s*`
const FIRST_PYTHON = new RegExp(FIRST + PYTHON)
const FIRST_JS = new RegExp(FIRST + JS)
const INLINE_PYTHON = new RegExp(ANYWHERE + PYTHON)
const INLINE_JS = new RegExp(ANYWHERE + JS)
// First in the command only: after a cd it is another project's environment.
const PROJECT_PYTHON = new RegExp(String.raw`^\s*(?:uv run |\.venv/bin/)${PYTHON}`)

/** `isFirst`: only inline code that the command starts with counts. */
export function steer(command: string, isFirst = false): Advice | undefined {
  const python = isFirst ? FIRST_PYTHON : INLINE_PYTHON
  const js = isFirst ? FIRST_JS : INLINE_JS

  if (python.test(command) || PROJECT_PYTHON.test(command)) return 'use-python'
  return js.test(command) ? 'use-ts' : undefined
}
