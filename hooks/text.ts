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

/** The model's title, else the first line that does something. */
export function titleOf(title: string | undefined, code: string) {
  const lines = code.split('\n').map(line => line.trim())
  const first = lines.find(line => line && !/^(import|from|#|\/\/)/.test(line))

  return lineOf(title?.trim() || first || lines[0] || '').slice(0, TITLE)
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
