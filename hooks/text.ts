import type { Language, Outcome } from '../types'

const TITLE = 60
// Colours and links in a terminal's output. Without them the rest reads as plain text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g
// A drawing with one of these is refused whole. Tab and newline are fine. The last two
// ranges are direction marks, which can make a title read as something else.
const UNSAFE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g

export const clean = (text: string) => text.replace(ESCAPES, '').replace(UNSAFE, '')

/** Text from code or a program, safe to draw. */
export const linesOf = (text: string) => clean(text).trimEnd().split('\n')

/** The same on one line, for a title or a name. */
export const lineOf = (text: string) => clean(text).replace(/\s+/g, ' ').trim()

export const short = (language: Language) => (language === 'python' ? 'py' : 'ts')

export function clock(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const minutes = two(Math.floor(seconds / 60) % 60)
  const hours = Math.floor(seconds / 3600)

  return `${hours ? `${hours}:` : ''}${minutes}:${two(seconds % 60)}`
}

/** A clock time, as `15:04`. */
export function time(at: number) {
  const date = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')

  return `${two(date.getHours())}:${two(date.getMinutes())}`
}

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

export const took = (ms: number) => `${(ms / 1000).toFixed(1)}s`

/** A text that ends in `…` where it was cut. */
export const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, Math.max(0, length - 1))}…` : text

/** The model's title, else the first line that does something. */
export function titleOf(title: string | undefined, code: string) {
  const lines = code.split('\n').map(line => line.trim())
  const first = lines.find(line => line && !/^(import|from|#|\/\/)/.test(line))

  return cut(lineOf(title?.trim() || first || lines[0] || ''), TITLE)
}

/** How a call ended, in a word or two. Nothing for one that ended well. */
export const ENDINGS: Record<Outcome, string | undefined> = {
  ok: undefined,
  error: 'failed',
  timeout: 'timed out',
  interrupted: 'stopped',
  crashed: 'crashed',
  denied: 'refused',
}

/** How a finished call went, which its symbol says without color too. */
export function markOf({ outcome, note }: { outcome: Outcome; note?: string }) {
  if (outcome === 'interrupted') return { symbol: '■', color: 'inactive' } as const
  if (outcome !== 'ok') return { symbol: '✗', color: 'error' } as const
  // `note`: a call that the code made was refused.
  if (note) return { symbol: '⚠', color: 'warning' } as const
  return { symbol: '✓', color: 'success' } as const
}

// Lines that the mod adds after the output. They are not the error.
const NOTE = /^\(.*\)$|^The user stopped this run\.$/
const PYTHON_FRAME = /^\s*File "<cell \d+>", line (\d+)/
const TS_FRAME = /^ {4}\[cell \d+\](?: in [^:]+)?: /
const EXCEPTION = /^(?:error:|(?:[A-Za-z_][\w.]*)?(?:Error|Exception|Exit|Interrupt):)/

/**
 * What a failed call's output says went wrong. `error`: the line of the exception, none
 * where no line reads as one. `tail`: the last line of a longer message. `isTrace`:
 * a line of the code is named. `lines`: the output without what the mod added to it.
 */
export function failureOf(output: string, language: Language, code: string) {
  const lines = linesOf(output)

  while (lines.length > 1 && NOTE.test(lines.at(-1)!)) lines.pop()

  const stopped = lines.at(-1)?.startsWith('Stopped: ') ? lines.at(-1) : undefined

  if (stopped) return { lines, error: stopped, isTrace: false }

  const source = code.split('\n').map(line => line.trim())
  const frame =
    language === 'python'
      ? lines.findLastIndex(line => PYTHON_FRAME.test(line))
      : lines.findIndex(line => TS_FRAME.test(line))
  // Python names the frame before the exception, TypeScript after it.
  const head = language === 'ts' && frame >= 0 ? lines.slice(0, frame) : lines
  let start = -1
  let line: number | undefined
  let quoted: string | undefined

  if (frame >= 0 && language === 'python') {
    line = Number(PYTHON_FRAME.exec(lines[frame]!)![1])
    start = lines.findIndex((each, at) => at > frame && /^\S/.test(each))
  } else if (frame >= 0) {
    // The lines are the transpiled cell's, so the report quotes them.
    quoted = lines[frame]!.replace(TS_FRAME, '')

    const first = source.indexOf(quoted)

    if (first >= 0 && first === source.lastIndexOf(quoted)) line = first + 1
  }
  // A tool's message holds a command's output, which can name errors of its own.
  if (start < 0) start = head.findLastIndex(each => each.startsWith('ToolError: '))
  if (start < 0) start = head.findLastIndex(each => EXCEPTION.test(each))
  if (start < 0 && head !== lines) start = head.length - 1

  const tail =
    frame >= 0 ? head.slice(start + 1).findLast(each => each.trim()) : undefined

  return {
    lines,
    error: head[start],
    tail: start >= 0 ? tail : undefined,
    line,
    source: quoted ?? (line ? source[line - 1] : undefined),
    isTrace: frame >= 0,
  }
}
