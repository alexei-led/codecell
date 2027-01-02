/** Runs the cells of bun.ts and holds their variables. */
import { createRequire } from 'node:module'
import vm from 'node:vm'

declare const self: Worker

const transpiler = new Bun.Transpiler({ loader: 'ts', replMode: true } as object)
const sources = new Map<string, string[]>()
const calls = new Map<number, (reply: Reply) => void>()
let callId = 0
// Calls and batches under way. A cell in which a call failed ends after them.
const pending = new Set<Promise<void>>()
// Errors of the cell's calls that its code got as errors.
let thrown = 0
// The most that a failed cell waits for its other calls.
const DRAIN_MS = 600_000
// How long it then waits for the next call of a chain, which can read a file first.
const QUIET_MS = 50
let isRunning = false
// Counts the cells, so that a batch that one left behind knows it is over.
let cell = 0

type Reply = {
  text?: string
  data?: { stdout?: string; returnCodeInterpretation?: string }
  error?: string
  saved?: string
}

/** A Claude Code tool call was refused or failed. */
class ToolError extends Error {
  override name = 'ToolError'
}

/** Keeps the cell from ending until the returned function is called. */
function hold() {
  let done = () => {}
  const over = new Promise<void>(resolve => (done = resolve))

  pending.add(over)
  return () => {
    pending.delete(over)
    done()
  }
}

const JSON_TOKEN =
  /\s*(?:([[{])|([\]}])|[,:]|"(?:[^"\\\n]|\\.)*"|-?\d[\d.eE+-]*|true|false|null)/y

/** The list or object that starts there, or as much as reads as JSON. */
function jsonAt(text: string, start: number) {
  let depth = 0
  let end = start

  JSON_TOKEN.lastIndex = start
  while (true) {
    const token = JSON_TOKEN.exec(text)

    if (!token) break
    end = JSON_TOKEN.lastIndex
    if (token[1]) depth++
    if (token[2] && --depth === 0) return text.slice(start, end)
  }
  // With the space after it: what is wrong can be on the next line.
  return text.slice(start, end) + /^\s*/.exec(text.slice(end))![0]
}

/** Reads as the text it holds. `.data` is the tool's structured result. */
class Text extends String {
  data?: Reply['data']

  /** The JSON value in it, also with other lines around it: a command's stderr is there too. */
  json() {
    const text = String(this)

    try {
      return JSON.parse(text)
    } catch {}

    let found: unknown[] = []
    let end = 0

    // Not an indented one, which is a part of something that is cut.
    for (const { index } of text.matchAll(/^[[{]/gm)) {
      if (index < end) continue

      const json = jsonAt(text, index)

      try {
        const value = JSON.parse(json)

        end = index + json.length
        // The rest of the line is empty. Then the bracket that closes something around it.
        const after = /^[^\S\n]*(?:\n\s*([\]}])?|$)/.exec(text.slice(end))

        if (!after) continue
        if (after[1] || /[,[]\s*$/.test(text.slice(Math.max(0, index - 200), index))) {
          // A part of a list that is cut or broken.
          found = []
          break
        }
        found.push(value)
      } catch {
        // A line such as "[warn] old".
        if (!json.includes('\n')) continue
        // A broken value: its parts are not the value.
        found = []
        break
      }
    }
    if (found.length === 1) return found[0]

    const what = found.length
      ? `${found.length} JSON values: parse each line`
      : 'no JSON value'

    throw new SyntaxError(`${what}. It starts with: ${text.slice(0, 200)}`)
  }

  /** console.log prints the text, and quotes it inside of a list or an object. */
  [Symbol.for('nodejs.util.inspect.custom')](depth: number, options: { depth: number }) {
    return depth < options.depth ? JSON.stringify(String(this)) : String(this)
  }
}

const withData = (text: string, data: Reply['data']) =>
  Object.assign(new Text(text), { data })

function fail(message: string): never {
  thrown++
  throw new ToolError(message)
}

/** A file as Edit compares it: with the line ends of Unix. */
const textOf = async (path: string) =>
  (await Bun.file(path).text()).replaceAll('\r\n', '\n')

/** The lines that are most like `old`, which is not in the text. */
function closest(text: string, old: string) {
  const words = (line: string) => new Set(line.match(/\w+|[^\w\s]/g))
  const wanted = old
    .replace(/^\n+|\n+$/g, '')
    .split('\n')
    .slice(0, 20)
    .map(words)
  const lines = text.split('\n').slice(0, 50_000)
  const found = lines.map(words)
  const likeness = (at: number) =>
    wanted.reduce((sum, a, i) => {
      const b = found[at + i]

      if (!b || a.size === 0 || b.size === 0) return sum
      return sum + (2 * [...a].filter(word => b.has(word)).length) / (a.size + b.size)
    }, 0)
  const [best, at] = lines.reduce(
    (most, _, i) => {
      const like = likeness(i)

      return like > most[0] ? [like, i] : most
    },
    [0, 0] as [number, number],
  )

  if (best === 0 || best < wanted.filter(({ size }) => size > 0).length / 3)
    return 'No lines of the file are like it.'
  return [
    `The closest, from line ${at + 1}:`,
    ...lines.slice(at, at + wanted.length).map(line => line.slice(0, 200)),
  ].join('\n')
}

/** Calls a Claude Code tool under the session's permission rules. */
async function tool(name: string, input: Record<string, unknown> = {}) {
  const id = ++callId
  const call = { type: 'call', id, tool: name, input: JSON.parse(JSON.stringify(input)) }

  if (!isRunning) {
    thrown++
    throw new ToolError('tools can only be called while a cell is running')
  }

  // Until the text is read too: only then can the caller go on.
  const release = hold()

  try {
    const reply = await new Promise<Reply>(resolve => {
      calls.set(id, resolve)
      postMessage(call)
    })

    if (reply.error != null) {
      const isMissed =
        name === 'Edit' && reply.error.includes('String to replace not found')
      const hint = isMissed
        ? await textOf(String(input.file_path)).then(
            text => `\n${closest(text, String(input.old_string))}`,
            () => '',
          )
        : ''

      fail(`${name}: ${reply.error}${hint}`)
    }
    const text = reply.saved
      ? await Bun.file(reply.saved)
          .text()
          .catch(error => fail(`${name}: cannot read the saved output: ${error}`))
      : (reply.text ?? '')

    // It came cut, as the text did.
    if (reply.saved && reply.data?.stdout !== undefined) reply.data.stdout = text

    return withData(text, reply.data)
  } finally {
    release()
  }
}

type Result = string & {
  data?: Reply['data']
  json(): unknown
  ok: boolean
  code: number | null
  command?: string
  why?: string
}

const failed = (text: string, code: number | null, why: string): Result =>
  Object.assign(withData(text, { stdout: text, stderr: '' } as Reply['data']), {
    ok: false,
    code,
    why,
  })

// A command that ran and failed. A refusal has no exit code, and always throws.
const EXIT = /^Bash: Exit code (\d+)\n?/

/** With `check: false`, a command that exits with a code other than 0 is a result. */
async function bash(command: string, input: Record<string, unknown> = {}) {
  const { check = true, ...rest } = input

  try {
    const result = await tool('Bash', { ...rest, command })
    const data = result.data as
      | {
          backgroundTaskId?: string
          interrupted?: boolean
          returnCodeInterpretation?: string
        }
      | undefined

    // Moved to the background, or cut off: it did not end, so it did not pass.
    if (data?.backgroundTaskId || data?.interrupted) {
      const why = data.backgroundTaskId ? 'still running' : 'interrupted'

      return Object.assign(result, { ok: false, code: null, why }) as Result
    }
    // Claude Code takes an exit of 1 from grep, test or diff for no failure.
    const code = data?.returnCodeInterpretation ? 1 : 0

    return Object.assign(result, { ok: true, code }) as Result
  } catch (error) {
    const ran = error instanceof ToolError ? EXIT.exec(error.message) : null

    if (check || !ran) throw error
    thrown--
    return failed(
      (error as Error).message.slice(ran[0].length),
      Number(ran[1]),
      `exit ${ran[1]}`,
    )
  }
}

/**
 * Runs commands in parallel. One result for each, in their order, failed ones too.
 * With `stopOnError`, no command starts after one failed; those that run go on.
 */
async function batch(
  commands: string | string[],
  {
    stopOnError = false,
    workers = 8,
    ...input
  }: { stopOnError?: boolean; workers?: number } & Record<string, unknown> = {},
) {
  // One string would run each of its characters.
  const list = typeof commands === 'string' ? [commands] : [...commands]
  const results: Result[] = []
  const refused = new Set<Result>()
  const own = cell
  const isOver = () => !isRunning || cell !== own
  let next = 0
  let isFailed = false

  async function work() {
    while (next < list.length && !isOver()) {
      const at = next++
      const command = list[at]!
      let result: Result

      if (stopOnError && isFailed)
        result = failed('skipped: an earlier command failed', null, 'skipped')
      else
        try {
          result = await bash(command, { ...input, check: false })
        } catch (error) {
          if (!(error instanceof ToolError)) throw error
          thrown--
          result = failed(error.message, null, error.message.slice(0, 400))
          refused.add(result)
        }
      isFailed ||= !result.ok
      results[at] = Object.assign(result, { command })
    }
  }

  // Until the line about failures is printed.
  const release = hold()

  try {
    // NaN would start none.
    const count = Math.max(1, Math.min(list.length, Math.floor(Number(workers)) || 8))

    await Promise.all(Array.from({ length: count }, work))
    // Its line would show in the output of the next cell.
    if (!isOver()) printFailures(results, refused)
  } finally {
    release()
  }
  return results
}

/**
 * Prints what failed, so that it shows also when the code does not look. Refusals come
 * first and are all named.
 */
function printFailures(results: Result[], refused: Set<Result>) {
  const bad = results.filter(({ ok }) => !ok)

  if (bad.length === 0) return

  const named = [
    ...bad.filter(r => refused.has(r)),
    ...bad.filter(r => !refused.has(r)).slice(0, 5),
  ]
  const more = bad.length > named.length ? ` and ${bad.length - named.length} more` : ''
  const why = named.map(r => `${r.command?.slice(0, 60)} (${r.why})`).join('; ')

  console.log(`batch: ${bad.length} of ${results.length} failed: ${why}${more}`)
}

/** A result of bash() or tool() is a String object. */
const isText = (value: unknown): value is string =>
  typeof value === 'string' || value instanceof String

const isPair = (change: unknown): change is [string, string] =>
  Array.isArray(change) && change.length === 2 && change.every(isText)

/**
 * Changes a file with Claude Code's Edit tool: `edit(path, old, new)`, or several changes
 * as `edit(path, [[old, new], ...])`. None is made unless each old text is there, once.
 */
async function edit(
  path: string,
  ...[old, now, last]:
    | [old: string, now: string, options?: { replaceAll?: boolean }]
    | [changes: [string, string][], options?: { replaceAll?: boolean }]
) {
  const isOne = isText(old)
  const given: unknown[] = isOne ? [[old, now]] : [...old]
  const changes = given.map(change => {
    // A string would be taken for a list of its characters.
    if (!isPair(change))
      fail(
        `edit: ${path}: nothing was changed. The changes are [[old, new], ...], not ${String(JSON.stringify(change)).slice(0, 80)}`,
      )
    return change.map(part => String(part).replaceAll('\r\n', '\n')) as [string, string]
  })
  const options = (isOne ? last : now) as { replaceAll?: boolean } | undefined
  const isAll = options?.replaceAll === true
  // Edit asks for it, and a rule can refuse it.
  const read = await tool('Read', { file_path: path, limit: 1 })
  const { file } = (read.data ?? {}) as { file?: { filePath?: string } }
  let text = await textOf(file?.filePath ?? path)

  for (const [i, [from, to]] of changes.entries()) {
    const parts = from === '' ? [] : text.split(from)
    let problem = ''

    if (from === '') problem = 'the old text is empty'
    else if (from === to) problem = 'the old and the new text are the same'
    else if (parts.length === 1)
      problem = `the old text is not there. ${closest(text, from)}`
    else if (parts.length > 2 && !isAll) {
      const at = parts.slice(0, -1).map(
        (_, n) =>
          parts
            .slice(0, n + 1)
            .join(from)
            .split('\n').length,
      )

      problem = `the old text is there ${at.length} times, at lines ${at.slice(0, 9).join(', ')}`
    }
    if (problem)
      fail(
        `edit: ${path}: nothing was changed. Change ${i + 1} of ${changes.length}: ${problem}`,
      )
    text = parts.join(to)
  }
  for (const [i, [from, to]] of changes.entries())
    try {
      await tool('Edit', {
        file_path: path,
        old_string: from,
        new_string: to,
        ...(isAll ? { replace_all: true } : {}),
      })
    } catch (error) {
      if (i > 0 && error instanceof ToolError)
        error.message += `\n(edit: ${i} of ${changes.length} changes are in ${path}.)`
      throw error
    }
  return withData(`${path}: ${changes.length} changed`, undefined)
}

const jobs = async () => (await tool('@jobs')).data
const stop = async (id: string) => String(await tool('@stop', { id }))

const require = createRequire(`${process.cwd()}/`)

Object.assign(globalThis, { tool, bash, batch, edit, jobs, stop, ToolError, require })

// `x = 5` and `const x = 5` have a value too. Printing it would be noise.
const ASSIGNS =
  /^(?:[\w$.]+|\{[^=]*\}|\[[^=]*\]) (?:\+|-|\*\*?|\/|%|&&?|\|\|?|\^|\?\?|<<|>>>?)?=(?![=>])/

function transpile(code: string) {
  try {
    return transpiler.transformSync(code)
  } catch (error) {
    if (!code.trimStart().startsWith('{')) throw error
    // It was read as an object. After a semicolon it is a block.
    return transpiler.transformSync(`;${code}`)
  }
}

async function execute(code: string, name: string) {
  const script = transpile(code)
  const last = script.split('__proto__: null,\n').at(-1)!.trimStart()

  sources.set(name, script.split('\n'))

  // The folder in the name is where imports resolve from.
  const result = await vm.runInThisContext(script, {
    filename: `${process.cwd()}/${name}`,
    importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  })

  if (result?.value === undefined) return
  if (ASSIGNS.test(last.replace(/^value: /, ''))) return
  console.log(result.value)
}

function report(error: unknown): string {
  // A cell with several syntax errors. Its own message is only "Parse error".
  if (error instanceof AggregateError && error.errors.length > 0)
    return error.errors.map(report).join('\n')
  if (!(error instanceof Error) || !error.stack) return Bun.inspect(error)

  // Lines are the transpiled cell's, so quote them instead of numbering them.
  const frames = [
    ...error.stack.matchAll(/^\s+at (?:(.+) \()?.*\/(\[cell \d+\]):(\d+)/gm),
  ]
  const where = frames.map(([, caller, name, line]) => {
    const source = sources.get(name!)?.[Number(line) - 1]?.trim() ?? ''

    return `    ${name}${caller && caller !== '<anonymous>' ? ` in ${caller}` : ''}: ${source}`
  })

  return [`${error.name}: ${error.message}`, ...where].join('\n')
}

process.on('uncaughtException', error => console.log('Uncaught:', report(error)))
process.on('unhandledRejection', error => console.log('Unhandled:', report(error)))

/** The class of what ended a cell. Its message holds a command's own output. */
function nameOf(error: unknown) {
  if (!(error instanceof Error)) return undefined
  return error instanceof ToolError
    ? `ToolError: ${error.message.split(':')[0]}`
    : String(error.name)
}

/**
 * Waits for the calls of a cell in which one failed: its end would cancel them, and
 * one failure in Promise.all must not cancel the commands beside it.
 */
async function drain() {
  const until = Date.now() + DRAIN_MS

  do {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>(done => (timer = setTimeout(done, until - Date.now())))

    await Promise.race([Promise.all(pending), late])
    clearTimeout(timer)
    await Bun.sleep(QUIET_MS)
  } while (pending.size > 0 && Date.now() < until)
}

// Not `onmessage`, which a cell could set.
self.addEventListener('message', async ({ data }: MessageEvent) => {
  if (data.type === 'result') {
    calls.get(data.id)?.(data)
    calls.delete(data.id)
    return
  }

  let ok = true
  let error: string | undefined

  isRunning = true
  cell++
  thrown = 0
  try {
    await execute(data.code, `[cell ${data.id}]`)
  } catch (cause) {
    ok = false
    error = nameOf(cause)
    console.log(report(cause))
  }
  if (thrown > 0) await drain()
  isRunning = false
  await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
  postMessage({ type: 'done', id: data.id, ok, error })
})
