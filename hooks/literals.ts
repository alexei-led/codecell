import type { Language } from '../types'

/** A part of a string: its own text, or the place of a variable. Undefined: of anything else. */
type Part = string | { name: string } | undefined
type Token =
  | { kind: 'string'; parts: Part[] }
  | { kind: 'word'; text: string }
  /** `pair`: for a closing bracket, where the one that it closes is. */
  | { kind: 'mark'; text: string; pair?: number }

/** What the strings that code gives a variable come to, by its name. None: not all known. */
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

/** What stands for a value that the code does not spell out. */
const UNREAD: Part[] = [undefined]

/**
 * What the code sets each variable to. All of it counts: one value that is not a string,
 * a list of strings or a variable leaves an UNREAD, and the name then stands for nothing.
 */
function readVariables(tokens: Token[], isPython: boolean) {
  const variables = new Map<string, Part[][]>()
  // The parameters whose values are known: those of a list's map().
  const read = new Set<number>()
  const closers = new Map<number, number>()
  const textAt = (at: number) => {
    const token = tokens[at]

    return token && token.kind !== 'string' ? token.text : ''
  }
  const add = (at: number, values: Part[][]) => {
    const token = tokens[at]

    // `a.b` is no variable.
    if (token?.kind !== 'word' || textAt(at - 1) === '.') return
    variables.set(token.text, [...(variables.get(token.text) ?? []), ...values])
  }
  /** Names that get a value from elsewhere, as parameters do. */
  const spoil = (from: number, to: number) => {
    for (let at = from; at < to; at++) if (!read.has(at)) add(at, [UNREAD])
  }

  /** The name before the signs of an `a **= b`. */
  const spoilBefore = (at: number) => {
    let name = at - 1

    while (/^[^\w\s()[\]{}]+$/.test(textAt(name))) name--
    spoil(name, name + 1)
  }

  for (const [at, token] of tokens.entries())
    if (token.kind === 'mark' && token.pair !== undefined) closers.set(token.pair, at)

  // "a" in `"a" + b` is not the whole of a value.
  const isWhole = (next: number) =>
    next >= tokens.length ||
    (/^[\n;,:)\]}]$/.test(textAt(next)) &&
      // A line that starts with `.` or `+` goes on with the last one.
      !(textAt(next) === '\n' && /^[-+.?|&*%<>=]/.test(textAt(next + 1))))
  const isValue = (at: number) => {
    const token = tokens[at]

    if (token?.kind === 'mark') return /^[)\]}]$/.test(token.text)
    return (
      token !== undefined && !isKeyword(token) && !/^(const|let|var)$/.test(textAt(at))
    )
  }

  /** The strings of a list, if it has nothing else. */
  const listAt = (at: number): Part[][] => {
    const items = tokens.slice(at + 1, closers.get(at) ?? at + 1)
    const strings = items.flatMap(item => (item.kind === 'string' ? [item.parts] : []))
    const isPlain = items.every(
      (item, i) =>
        (item.kind === 'string' && isWhole(at + i + 2)) ||
        (item.kind === 'mark' && /^[,\n]$/.test(item.text)),
    )

    return isPlain && strings.length > 0 ? strings : [UNREAD]
  }
  const valuesAt = (at: number, isLoop = false): Part[][] => {
    const token = tokens[at]
    const end = closers.get(at) ?? at

    // `[f(x) for x in ["a"] if x]`
    if (!isWhole(end + 1) && !(isLoop && /^(if|for)$/.test(textAt(end + 1))))
      return [UNREAD]
    if (token?.kind === 'string') return [token.parts]
    if (token?.kind === 'word') return [[{ name: token.text }]]
    return /^[[(]$/.test(token?.text ?? '') ? listAt(at) : [UNREAD]
  }

  /** `=`: one name gets its value. Several get parts of one. */
  const assign = (at: number) => {
    let from = at
    let start = 0
    let hasSeveral = false

    if (!isPython) {
      // `{ a, b } = x`, and not `a[b] = x`
      const opened = tokens[at - 1]?.kind === 'mark' ? closedBy(at - 1) : undefined

      // `a ??= b`
      if (tokens[at - 1]?.kind === 'mark' && opened === undefined) spoilBefore(at)
      else if (opened === undefined) add(at - 1, valuesAt(at + 1))
      else if (!isValue(opened - 1)) spoil(opened, at)
      return
    }
    while (from > 0 && !/^[\n;:]$/.test(textAt(from - 1))) {
      from--
      // `a = b = x`
      if (textAt(from) === '=') start ||= from + 1
      if (textAt(from) === ',' && !start) hasSeveral = true
      // An argument's name, in a call.
      if (/^[([{]$/.test(textAt(from))) return
      from = closedBy(from) ?? from
    }
    from = start || from
    if (hasSeveral || /^[([]$/.test(textAt(from))) spoil(from, at)
    else if (from === at - 1) add(from, valuesAt(at + 1))
  }
  const closedBy = (at: number) => {
    const token = tokens[at]

    return token?.kind === 'mark' ? token.pair : undefined
  }
  const loop = (at: number) => {
    let from = at + 1
    let end = from

    while (/^(\(|const|let|var)$/.test(textAt(from))) from++
    while (end < tokens.length && !/^(in|of|[;:{])$/.test(textAt(end))) end++
    if (!/^(in|of)$/.test(textAt(end))) return
    if (end === from + 1) add(from, valuesAt(end + 1, true))
    else spoil(from, end)
  }
  /** `["a", "b"].map(async name => ...)` */
  const map = (at: number) => {
    const list = closedBy(at - 2) ?? at - 2
    let name = at + 1

    while (/^(\(|async)$/.test(textAt(name))) name++
    // `x["a"]` is no list.
    if (!/^(=>|\)|,)$/.test(textAt(name + 1)) || isValue(list - 1)) return
    if (textAt(list) === '[') add(name, listAt(list))
    else if (tokens[list]?.kind === 'word' && textAt(list - 1) !== '.')
      add(name, [[{ name: textAt(list) }]])
    else return
    read.add(name)
  }
  const endOfLine = (at: number) => {
    let end = at

    while (end < tokens.length && !/^[\n;]$/.test(textAt(end)))
      end = (closers.get(end) ?? end) + 1
    return end
  }

  for (const [at, token] of tokens.entries()) {
    const { text } = token.kind === 'string' ? { text: '' } : token
    const end = closers.get(at)

    if (token.kind === 'word') {
      if (text === 'for') loop(at)
      // `as a`, `as (a, b)`
      else if (text === 'as') spoil(at + 1, closers.get(at + 1) ?? at + 2)
      else if (isPython && text === 'case') spoil(at + 1, endOfLine(at + 1))
      else if (text === 'import') spoil(at + 1, endOfLine(at + 1))
      else if (isPython && text === 'def') {
        // `def f[T](a):`
        const opened = (closers.get(at + 2) ?? at + 1) + 1

        spoil(at + 2, Math.max(closers.get(at + 2) ?? 0, closers.get(opened) ?? 0))
      } else if (isPython && text === 'lambda') {
        let until = at + 1

        while (until < tokens.length && textAt(until) !== ':') until++
        spoil(at + 1, until)
      } else if (
        /^(append|extend|insert|push|unshift|splice|fill)$/.test(text) &&
        textAt(at - 1) === '.'
      )
        spoil(at - 2, at - 1)
      else if (/^(map|flatMap|forEach)$/.test(text) && textAt(at - 1) === '.') map(at)
      else if (
        // `name: Type = value`
        textAt(at + 1) === ':' &&
        /^(|[\n;]|const|let|var)$/.test(textAt(at - 1))
      ) {
        const line = endOfLine(at)
        const value = tokens.findIndex((_, i) => i > at && i < line && textAt(i) === '=')

        if (value >= 0) add(at, valuesAt(value + 1))
      }
    } else if (text === '=') assign(at)
    else if (text === ':=') add(at - 1, valuesAt(at + 1))
    else if (/^[-+*/%&|^<>]=$/.test(text)) spoilBefore(at)
    else if (text === '=>') spoil(at - 1, at)
    else if (
      // `function f(a) {`, `(a): string => `, `catch (e) {`
      !isPython &&
      text === '(' &&
      end !== undefined &&
      /^(=>|[{:])$/.test(textAt(end + 1)) &&
      !/^(if|for|while|switch)$/.test(textAt(at - 1))
    )
      spoil(at, end)
  }
  return variables
}

/**
 * The strings that code spells out: its literals, and those with variables in them that
 * the code sets to literals, as `repo = "/x"` and `f"git -C {repo} log"`. Comments and
 * text that the code gets from elsewhere are not among them, nor is a string with a
 * variable that gets such text anywhere. `names` has the variables of earlier code in the
 * same interpreter, and gets those of this code.
 *
 * It reads the code as text and runs nothing.
 */
export function literalsOf(code: string, language: Language, names: Names = new Map()) {
  const tokens = readTokens(code, language)
  const variables = readVariables(tokens, language === 'python')
  const known = new Map<string, string[]>()

  const valuesOf = (name: string): string[] => {
    const done = known.get(name)

    if (done) return done
    // For a variable that is set from itself.
    known.set(name, [])

    const all = [
      ...[names.get(name) ?? []].slice(names.has(name) ? 0 : 1),
      ...(variables.get(name) ?? []).map(resolve),
    ]
    const values = all.some(some => some.length === 0) ? [] : [...new Set(all.flat())]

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

  for (const name of variables.keys()) names.set(name, valuesOf(name))
  return literals
}
