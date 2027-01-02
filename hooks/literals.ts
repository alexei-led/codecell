import type { Language } from '../types'

/** A part of a string: its own text, or the place of a variable. Undefined: of anything else. */
type Part = string | { name: string } | undefined
type Token =
  | { kind: 'string'; parts: Part[]; isNumber?: true }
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
    else if (number) tokens.push({ kind: 'string', parts: [number], isNumber: true })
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

// A word before a `(` that makes no call of it.
const NO_CALL =
  /^(if|elif|for|while|switch|catch|except|with|as|in|of|is|and|or|not|return|yield|await|async|import|lambda|function|assert|del|else|typeof|void|delete)$/
const DECLARES = /^(def|function|get|set)$/

/**
 * What the code sets each variable to. A name counts only if each place that has it is
 * known: one that sets it to strings, or one that only reads it. Any other place, such as
 * a parameter, a pattern or an import, leaves an UNREAD: the name then stands for nothing.
 */
function readVariables(tokens: Token[], isPython: boolean) {
  const variables = new Map<string, Part[][]>()
  // The places that are dealt with.
  const known = new Set<number>()
  const closers = new Map<number, number>()
  // For each token, the bracket that it is in.
  const openers: (number | undefined)[] = []
  const open: number[] = []

  for (const [at, token] of tokens.entries()) {
    const text = token.kind === 'mark' ? token.text : ''

    if (token.kind === 'mark' && token.pair !== undefined) {
      closers.set(token.pair, at)
      open.pop()
    }
    openers.push(open.at(-1))
    if (/^[([{]$/.test(text)) open.push(at)
  }

  const textAt = (at: number) => {
    const token = tokens[at]

    return token && token.kind !== 'string' ? token.text : ''
  }
  const isWord = (at: number) => tokens[at]?.kind === 'word'
  const closedBy = (at: number) => {
    const token = tokens[at]

    return token?.kind === 'mark' ? token.pair : undefined
  }
  const afterClose = (at: number) => {
    const next = (closers.get(at) ?? tokens.length) + 1

    return textAt(next) === '\n' ? textAt(next + 1) : textAt(next)
  }
  const set = (at: number, values: Part[][]) => {
    const token = tokens[at]

    // `a.b` is no variable. `...b` is.
    if (token?.kind !== 'word') return
    if (textAt(at - 1) === '.' && textAt(at - 2) !== '.') return
    known.add(at)
    variables.set(token.text, [...(variables.get(token.text) ?? []), ...values])
  }
  const spoil = (from: number, to: number) => {
    for (let at = from; at < to; at++) set(at, [UNREAD])
  }

  // "a" in `"a" + b` is not the whole of a value.
  const isWhole = (next: number) =>
    next >= tokens.length ||
    (/^[\n;,:)\]}]$/.test(textAt(next)) &&
      // A line that starts with `.` or `+` goes on with the last one.
      !(textAt(next) === '\n' && /^[-+.?|&*%<>=]/.test(textAt(next + 1))))

  /** `"a"`, or `"a" + b`, and where it ends. `isString`: a variable alone can be a list. */
  const sumAt = (from: number) => {
    const parts: Part[] = []
    let isString = false

    for (let at = from; ; at++) {
      const token = tokens[at]
      const isNext = textAt(at + 1) === '+'

      if (!token || token.kind === 'mark') return undefined
      // `1 + 2` is no text.
      if (token.kind === 'string' && token.isNumber && (isNext || at > from))
        return undefined
      if (token.kind === 'string') {
        parts.push(...token.parts)
        isString = true
      } else parts.push({ name: token.text })
      if (!isNext) return { parts, isString, end: at + 1 }
      at++
      if (textAt(at + 1) === '\n') at++
    }
  }
  /** The strings of a list, if it has nothing else. */
  const listAt = (at: number): Part[][] => {
    const close = closers.get(at) ?? at
    const strings: Part[][] = []

    for (let item = at + 1; item < close; item++) {
      const sum = sumAt(item)

      if (!sum?.isString || !(sum.end === close || textAt(sum.end) === ','))
        return [UNREAD]
      strings.push(sum.parts)
      item = sum.end
    }
    return strings.length > 0 ? strings : [UNREAD]
  }
  const valuesAt = (at: number, isLoop = false): Part[][] => {
    const token = tokens[at]
    const sum = sumAt(at)
    const end = sum ? sum.end - 1 : (closers.get(at) ?? at)

    // `[f(x) for x in ["a"] if x]`
    if (!isWhole(end + 1) && !(isLoop && /^(if|for)$/.test(textAt(end + 1))))
      return [UNREAD]
    if (sum) return [sum.parts]
    return token?.kind === 'mark' && /^[[(]$/.test(token.text) ? listAt(at) : [UNREAD]
  }

  const endOfLine = (at: number) => {
    let end = at

    while (end < tokens.length && !/^[\n;]$/.test(textAt(end)))
      end = (closers.get(end) ?? end) + 1
    return end
  }
  const loop = (at: number) => {
    let from = at + 1

    while (/^(\(|await|const|let|var)$/.test(textAt(from))) from++

    let end = from

    while (end < tokens.length && !/^(in|of|[;:])$/.test(textAt(end)))
      end = (closers.get(end) ?? end) + 1
    if (!/^(in|of)$/.test(textAt(end))) return
    if (end === from + 1) set(from, valuesAt(end + 1, true))
    else spoil(from, end)
    if (isWord(end + 1)) known.add(end + 1)
  }
  /** `["a", "b"].map(async name => ...)` */
  const map = (at: number) => {
    const list = closedBy(at - 2) ?? at - 2
    let name = at + 1

    while (/^(\(|async)$/.test(textAt(name))) name++
    if (!/^(=>|\)|,)$/.test(textAt(name + 1))) return
    // `x["a"]` is no list.
    if (textAt(list) === '[' && /^([\n;,:=([{]|return|await|)$/.test(textAt(list - 1)))
      set(name, listAt(list))
    else if (isWord(list) && textAt(list - 1) !== '.')
      set(name, [[{ name: textAt(list) }]])
  }
  /** `name = value` or `name: Type = value`, as a statement. */
  const assign = (at: number) => {
    const next = textAt(at + 1)
    const isStatement = isPython
      ? /^[\n;:]?$/.test(textAt(at - 1)) && openers[at] === undefined
      : /^([\n;)}]|const|let|var|)$/.test(textAt(at - 1))

    if (!isStatement) return
    if (next === '=') set(at, valuesAt(at + 2))
    else if (next === ':' && textAt(at - 1) !== ':') {
      const line = endOfLine(at)
      const value = tokens.findIndex((_, i) => i > at && i < line && textAt(i) === '=')

      if (value >= 0) set(at, valuesAt(value + 1))
    }
  }

  const isCall = (at: number) =>
    textAt(at) === '(' &&
    isWord(at - 1) &&
    (textAt(at - 2) === '.' ||
      (!NO_CALL.test(textAt(at - 1)) && !DECLARES.test(textAt(at - 2)))) &&
    // `f(a) {` and `f(a): string {` are methods.
    (isPython || !/^(=>|[{:])$/.test(afterClose(at)))
  /** Whether a place is an argument of a call, also in a list or an object there. */
  const isArgument = (at: number) => {
    let opened = openers[at]

    while (
      opened !== undefined &&
      /^[[{]$/.test(textAt(opened)) &&
      /^[(,:[]$/.test(textAt(opened - 1)) &&
      afterClose(opened) !== '='
    )
      opened = openers[opened]
    return opened !== undefined && isCall(opened)
  }
  /** Whether a place only reads its name. */
  const isRead = (at: number) => {
    const before = textAt(at - 1)
    const next = textAt(at + 1)

    if (/^(\.|\[|[=!]==?|\+)$/.test(next)) return true
    // `a[name]`, and not `const [name]`
    if (before === '[' && next === ']' && isWord(at - 2))
      return !NO_CALL.test(textAt(at - 2)) && !/^(const|let|var)$/.test(textAt(at - 2))
    // `f(name=value)` sets no variable.
    if (isPython && next === '=') return isArgument(at)
    if (!isWhole(at + 1) && !/^(%|if|else|and|or|in|not|is|as)$/.test(next)) return false
    if (/^(\+|[=!]==?|return|if|elif|else|not|and|or|in)$/.test(before)) return true
    // `a = b, c = d` sets b.
    if (before === '=') return !(isPython && next === ',' && !isArgument(at))
    return /^[(,:[{]$/.test(before) && isArgument(at)
  }

  for (const [at, token] of tokens.entries()) {
    if (token.kind === 'string') continue

    const { text } = token

    if (text === ':=') set(at - 1, valuesAt(at + 1))
    if (token.kind !== 'word') continue

    if (textAt(at - 1) === '.') {
      if (/^(map|flatMap|forEach)$/.test(text)) map(at)
      else if (/^(append|extend|insert|push|unshift|splice|fill)$/.test(text))
        spoil(at - 2, at - 1)
    } else if (text === 'for') loop(at)
    else if (isPython && text === 'case') spoil(at + 1, endOfLine(at + 1))
    else if (isPython && text === 'lambda') {
      let until = at + 1

      while (until < tokens.length && textAt(until) !== ':') until++
      spoil(at + 1, until)
    } else if (!known.has(at)) assign(at)
  }
  for (const at of tokens.keys()) if (!known.has(at) && !isRead(at)) set(at, [UNREAD])

  const sums = [...tokens.keys()].flatMap(at => {
    const sum = textAt(at + 1) === '+' ? sumAt(at) : undefined
    const isStart =
      at === 0 ||
      (tokens[at - 1]?.kind !== 'string' &&
        /^([(,=[{:;\n]|=>|return|await|else)$/.test(textAt(at - 1)))

    return sum?.isString && isStart && isWhole(sum.end) ? [sum.parts] : []
  })

  return { variables, sums }
}

/**
 * The strings that code spells out: its literals, and those with variables in them that
 * the code sets to literals, as `repo = "/x"` and `f"git -C {repo} log"` or
 * `"git -C " + repo`. Comments and
 * text that the code gets from elsewhere are not among them, nor is a string with a
 * variable that gets such text anywhere. `names` has the variables of earlier code in the
 * same interpreter, and gets those of this code.
 *
 * It reads the code as text and runs nothing.
 */
export function literalsOf(code: string, language: Language, names: Names = new Map()) {
  const tokens = readTokens(code, language)
  const { variables, sums } = readVariables(tokens, language === 'python')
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
  const literals = new Set([
    ...tokens.flatMap(token => (token.kind === 'string' ? resolve(token.parts) : [])),
    ...sums.flatMap(resolve),
  ])

  for (const name of variables.keys()) names.set(name, valuesOf(name))
  return literals
}
