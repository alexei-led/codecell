import type { Language, Outcome } from '../types'

const TITLE = 60
// Tab and newline are the only control characters a drawing takes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
export const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

export const linesOf = (text: string) => text.replace(CONTROL, '').trimEnd().split('\n')

export const short = (language: Language) => (language === 'python' ? 'py' : 'ts')

export function clock(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const minutes = two(Math.floor(seconds / 60) % 60)
  const hours = Math.floor(seconds / 3600)

  return `${hours ? `${hours}:` : ''}${minutes}:${two(seconds % 60)}`
}

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** The model's title, else the first line that does something. */
export function titleOf(title: string | undefined, code: string) {
  const lines = code.split('\n').map(line => line.trim())
  const first = lines.find(line => line && !/^(import|from|#|\/\/)/.test(line))

  return (title?.trim() || first || lines[0] || '').slice(0, TITLE)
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
