/** Runs the cells of bun.ts and holds their variables. */
import { createRequire } from 'node:module'
import vm from 'node:vm'

declare const self: Worker

const transpiler = new Bun.Transpiler({ loader: 'ts', replMode: true } as object)
const sources = new Map<string, string[]>()
const calls = new Map<number, (reply: Reply) => void>()
let callId = 0
// Calls under way. A cell ends after them: its end cancels what still runs.
const pending = new Set<Promise<void>>()
// Errors of the cell's calls that its code got as errors.
let thrown = 0
// The most that a failed cell waits for its other calls.
const DRAIN_MS = 600_000
let isRunning = false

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

/** Calls a Claude Code tool under the session's permission rules. */
async function tool(name: string, input: Record<string, unknown> = {}) {
  if (!isRunning) throw new ToolError('tools can only be called while a cell is running')

  const id = ++callId
  const call = { type: 'call', id, tool: name, input: JSON.parse(JSON.stringify(input)) }
  const answered = new Promise<Reply>(resolve => {
    calls.set(id, resolve)
    postMessage(call)
  })
  // Its own promise: a handler on the caller's would hide a failure nobody awaited.
  const over = answered.then(() => {
    pending.delete(over)
  })

  pending.add(over)
  const reply = await answered

  if (reply.error != null) {
    thrown++
    throw new ToolError(`${name}: ${reply.error}`)
  }
  const text = reply.saved ? await Bun.file(reply.saved).text() : (reply.text ?? '')

  // It came cut, as the text did.
  if (reply.saved && reply.data?.stdout !== undefined) reply.data.stdout = text

  // Reads as the tool's text; `.data` is its structured result.
  return Object.assign(new String(text), { data: reply.data })
}

type Result = string & {
  data?: Reply['data']
  ok: boolean
  code: number | null
  command?: string
  why?: string
}

const failed = (text: string, code: number | null, why: string): Result =>
  Object.assign(new String(text), {
    data: { stdout: text, stderr: '' },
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
  { stopOnError = false, workers = 8, ...input }: Record<string, unknown> = {},
) {
  // One string would run each of its characters.
  const list = typeof commands === 'string' ? [commands] : [...commands]
  const results: Result[] = []
  const refused = new Set<Result>()
  let next = 0
  let isFailed = false

  async function work() {
    while (next < list.length) {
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

  await Promise.all(Array.from({ length: Math.max(1, Number(workers)) }, work))

  // Printed, so that a failure shows also when the code does not look. Refusals
  // come first and are all named.
  const bad = results.filter(({ ok }) => !ok)

  if (bad.length > 0) {
    const named = [
      ...bad.filter(r => refused.has(r)),
      ...bad.filter(r => !refused.has(r)).slice(0, 5),
    ]
    const more = bad.length > named.length ? ` and ${bad.length - named.length} more` : ''
    const why = named.map(r => `${r.command?.slice(0, 60)} (${r.why})`).join('; ')

    console.log(`batch: ${bad.length} of ${results.length} failed: ${why}${more}`)
  }
  return results
}
const jobs = async () => (await tool('@jobs')).data
const stop = async (id: string) => String(await tool('@stop', { id }))

const require = createRequire(`${process.cwd()}/`)

Object.assign(globalThis, { tool, bash, batch, jobs, stop, ToolError, require })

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
    : error.name
}

/**
 * Waits for the calls of a cell in which one failed: its end would cancel them, and
 * one failure in Promise.all must not cancel the commands beside it.
 */
async function drain() {
  const until = Date.now() + DRAIN_MS

  while (pending.size > 0 && Date.now() < until) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>(done => (timer = setTimeout(done, until - Date.now())))

    await Promise.race([Promise.all(pending), late])
    clearTimeout(timer)
    // The next call of a chain starts in between.
    await new Promise<void>(done => setImmediate(done))
  }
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
  thrown = 0
  try {
    await execute(data.code, `[cell ${data.id}]`)
  } catch (cause) {
    ok = false
    error = nameOf(cause)
    console.log(report(cause))
  }
  if (!ok || thrown > 0) await drain()
  isRunning = false
  await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
  postMessage({ type: 'done', id: data.id, ok, error })
})
