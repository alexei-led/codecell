import type { Language } from '../types'

/** A part of a string: its own text, or the place of a variable. Undefined: of anything else. */
type Part = string | { name: string } | undefined
type Token =
  | { kind: 'string'; parts: Part[] }
  | { kind: 'word'; text: string }
  /** `pair`: for a closing bracket, where the one that it closes is. */
  | { kind: 'mark'; text: string; pair?: number }

/** What the strings that code gives a variable come to, by its name. */
export type Names = Map<string, string[]>

// A string with several variables multiplies what each can be.
const MOST_VALUES = 200
const MOST_CHARS = 1_000_000

const PYTHON_STRING = /([rbuft]{0,2})("""|'''|"|')/iy
const TS_STRING = /()(["'`])/y
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy
const NUMBER = /\d[\w.]*/y
const REGEX = /\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\//y
const MARK = /=>|[-+*/%&|^!<>:=]=+|./suy
// quote() changes few values. One that it changes matches no command.
const VARIABLE = /^(?:(?:shlex\.)?quote\(\s*)?([\p{L}_$][\p{L}\p{N}_$]*)\s*\)?$/u
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\n': '' }

function matchAt(pattern: RegExp, code: string, at: number) {
  pattern.lastIndex = at
  return pattern.exec(code)
}

/** Where the `}` of a place in a string is, or -1. `at`: after its `{`. */
function endOfPlace(code: string, at: number) {
  let depth = 1

  for (let i = at; i < code.length; i++) {
    const char = code.charAt(i)

    if (char === '{') depth++
    else if (char === '}' && --depth === 0) return i
    else if ('"\'`'.includes(char))
      for (i++; i < code.length && code[i] !== char; i++) if (code[i] === '\\') i++
  }
  return -1
}

/** The character that an escape stands for, and where the code goes on. */
function readEscape(code: string, at: number, isPython: boolean): [string, number] {
  const char = code.charAt(at + 1)
  const [all, x, u] = matchAt(/\\(?:x([\da-f]{2})|u([\da-f]{4}))/iy, code, at) ?? []

  if (all)
    return [String.fromCharCode(Number.parseInt(x ?? u ?? '', 16)), at + all.length]
  if (char in ESCAPES) return [ESCAPES[char] ?? '', at + 2]
  // Python keeps the backslash of an escape that it does not know.
  return [isPython && !'\\\'"'.includes(char) ? `\\${char}` : char, at + 2]
}

type StringKind = { isPython: boolean; isRaw: boolean; place?: string }

/** The string whose text starts at `at`, and where the code goes on after it. */
function readString(
  code: string,
  at: number,
  quote: string,
  { isPython, isRaw, place }: StringKind,
): [Part[], number] {
  const parts: Part[] = []
  let text = ''
  let i = at

  while (i < code.length && !code.startsWith(quote, i)) {
    const char = code.charAt(i)

    if (char === '\\') {
      const [read, next] = readEscape(code, i, isPython)

      text += isRaw ? code.slice(i, i + 2) : read
      i = isRaw ? i + 2 : next
    } else if (isPython && place && ['{{', '}}'].includes(code.slice(i, i + 2))) {
      text += char
      i += 2
    } else if (place && code.startsWith(place, i)) {
      const from = i + place.length
      const end = endOfPlace(code, from)

      if (end < 0) return [[undefined], code.length]

      const name = VARIABLE.exec(code.slice(from, end).trim())?.[1]

      parts.push(text, name === undefined ? undefined : { name })
      text = ''
      i = end + 1
    } else {
      text += char
      i++
    }
  }
  return [[...parts, text], i + quote.length]
}

const isKeyword = (token: Token) =>
  token.kind === 'word' && /^(return|typeof|case|await|of|in)$/.test(token.text)

/** Where a comment or a continued line that starts at `at` ends. */
function endOfSkipped(code: string, at: number, isPython: boolean) {
  const until = (end: string, from: number) => {
    const found = code.indexOf(end, from)

    return found < 0 ? code.length : found
  }

  if (isPython && code.startsWith('\\\n', at)) return at + 2
  if (isPython ? code[at] === '#' : code.startsWith('//', at)) return until('\n', at)
  if (!isPython && code.startsWith('/*', at)) return until('*/', at + 2) + 2
  return undefined
}

function readTokens(code: string, language: Language): Token[] {
  const isPython = language === 'python'
  const tokens: Token[] = []
  const open: number[] = []
  let at = 0

  while (at < code.length) {
    const char = code.charAt(at)
    const last = tokens.at(-1)
    const skipped = endOfSkipped(code, at, isPython)

    if (skipped !== undefined) {
      at = skipped
      continue
    }

    const [start, prefix = '', quote] =
      matchAt(isPython ? PYTHON_STRING : TS_STRING, code, at) ?? []

    if (start && quote) {
      const isTemplate = isPython ? /[ft]/i.test(prefix) : quote === '`'
      const [parts, next] = readString(code, at + start.length, quote, {
        isPython,
        isRaw: /r/i.test(prefix),
        place: isTemplate ? (isPython ? '{' : '${') : undefined,
      })

      // Python joins strings that follow each other, and a piece of one is no string.
      if (isPython && last?.kind === 'string') last.parts.push(...parts)
      else tokens.push({ kind: 'string', parts })
      at = next
      continue
    }

    const word = matchAt(WORD, code, at)?.[0]
    const number = matchAt(NUMBER, code, at)?.[0]
    // A `/` after a value divides. Elsewhere it starts a pattern, which can hold quotes.
    const isAfterValue =
      last?.kind === 'mark' ? /^[)\]}]$/.test(last.text) : last && !isKeyword(last)
    const pattern =
      isPython || char !== '/' || isAfterValue ? undefined : matchAt(REGEX, code, at)?.[0]
    // A line's end ends a statement, outside brackets.
    const isSpace = /\s/.test(char) && (char !== '\n' || open.length > 0)
    const mark = isSpace ? undefined : matchAt(MARK, code, at)?.[0]

    if (word) tokens.push({ kind: 'word', text: word })
    else if (number) tokens.push({ kind: 'string', parts: [number] })
    else if (mark && !pattern) {
      const pair = /^[)\]}]$/.test(mark) ? open.pop() : undefined

      if (/^[([{]$/.test(mark)) open.push(tokens.length)
      tokens.push({ kind: 'mark', text: mark, pair })
    }
    at += (word ?? number ?? pattern ?? mark ?? char).length
  }
  return tokens
}

/** What the code sets each variable to, as far as that is a string, a list or a variable. */
function readVariables(tokens: Token[]) {
  const variables = new Map<string, Part[][]>()
  const textAt = (at: number) => {
    const token = tokens[at]

    return token && token.kind !== 'string' ? token.text : ''
  }

  // "a" in `"a" + b` is not the whole of a value.
  const isWhole = (next: number) => /^([\n;,:)\]}]|)$/.test(textAt(next))

  const valuesAt = (at: number): Part[][] => {
    const token = tokens[at]

    if (token?.kind === 'string') return isWhole(at + 1) ? [token.parts] : []
    if (token?.kind === 'word') return isWhole(at + 1) ? [[{ name: token.text }]] : []
    if (token?.text !== '[' && token?.text !== '(') return []

    const end = tokens.findIndex(other => other.kind === 'mark' && other.pair === at)

    return tokens
      .slice(at, end < 0 ? at : end)
      .flatMap((other, i) =>
        other.kind === 'string' && isWhole(at + i + 1) ? [other.parts] : [],
      )
  }
  const bind = (at: number, from: number) => {
    const token = tokens[at]

    if (token?.kind !== 'word') return
    variables.set(token.text, [...(variables.get(token.text) ?? []), ...valuesAt(from)])
  }

  for (const [at, token] of tokens.entries()) {
    if (token.kind !== 'word') continue

    let name = at + 1

    if (/^:?=$/.test(textAt(at + 1))) bind(at, at + 2)
    else if (token.text === 'for') {
      while (/^(\(|const|let|var)$/.test(textAt(name))) name++
      if (/^(in|of)$/.test(textAt(name + 1))) bind(name, name + 2)
    } else if (
      // ["a", "b"].map(async name => ...)
      /^(map|flatMap|forEach)$/.test(token.text) &&
      textAt(at - 1) === '.'
    ) {
      const list = tokens[at - 2]

      while (/^(\(|async)$/.test(textAt(name))) name++
      bind(name, list?.kind === 'mark' ? (list.pair ?? -1) : at - 2)
    }
  }
  return variables
}

/**
 * The strings that code spells out: its literals, and those with variables in them that
 * the code sets to literals, as `repo = "/x"` and `f"git -C {repo} log"`. Comments and
 * text that the code gets from elsewhere are not among them. `names` has the variables of
 * earlier code in the same interpreter, and gets those of this code.
 *
 * It reads the code as text and runs nothing. Where it reads wrong, a command is missing
 * from the list and gets a check of its own.
 */
export function literalsOf(code: string, language: Language, names: Names = new Map()) {
  const tokens = readTokens(code, language)
  const variables = readVariables(tokens)
  const known = new Map<string, string[]>()

  const valuesOf = (name: string): string[] => {
    const done = known.get(name)

    if (done) return done
    // For a variable that is set from itself.
    known.set(name, [])

    const values = [
      ...new Set([
        ...(names.get(name) ?? []),
        ...(variables.get(name) ?? []).flatMap(resolve),
      ]),
    ]

    known.set(name, values)
    return values
  }
  const resolve = (parts: Part[]): string[] => {
    let made = ['']

    for (const part of parts) {
      const values =
        typeof part === 'string' ? [part] : part === undefined ? [] : valuesOf(part.name)

      if (values.length === 0 || made.length * values.length > MOST_VALUES) return []
      made = made.flatMap(start => values.map(value => start + value))
      if (made.reduce((sum, { length }) => sum + length, 0) > MOST_CHARS) return []
    }
    return made
  }
  const literals = new Set(
    tokens.flatMap(token => (token.kind === 'string' ? resolve(token.parts) : [])),
  )

  for (const name of variables.keys()) {
    const values = valuesOf(name)

    if (values.length > 0) names.set(name, values)
  }
  return literals
}
