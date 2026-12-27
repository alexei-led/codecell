/** Runs the cells of bun.ts and holds their variables. */
import { createRequire } from 'node:module'
import vm from 'node:vm'

declare const self: Worker

const transpiler = new Bun.Transpiler({ loader: 'ts', replMode: true } as object)
const sources = new Map<string, string[]>()
const calls = new Map<number, (reply: Reply) => void>()
let callId = 0
let isRunning = false

type Reply = {
  text?: string
  data?: { stdout?: string }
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
  const reply = await new Promise<Reply>(resolve => {
    calls.set(id, resolve)
    postMessage(call)
  })

  if (reply.error != null) throw new ToolError(`${name}: ${reply.error}`)
  const text = reply.saved ? await Bun.file(reply.saved).text() : (reply.text ?? '')

  // It came cut, as the text did.
  if (reply.saved && reply.data?.stdout !== undefined) reply.data.stdout = text

  // Reads as the tool's text; `.data` is its structured result.
  return Object.assign(new String(text), { data: reply.data })
}

const bash = (command: string, input: Record<string, unknown> = {}) =>
  tool('Bash', { ...input, command })
const jobs = async () => (await tool('@jobs')).data
const stop = async (id: string) => String(await tool('@stop', { id }))

const require = createRequire(`${process.cwd()}/`)

Object.assign(globalThis, { tool, bash, jobs, stop, ToolError, require })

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

// Not `onmessage`, which a cell could set.
self.addEventListener('message', async ({ data }: MessageEvent) => {
  if (data.type === 'result') {
    calls.get(data.id)?.(data)
    calls.delete(data.id)
    return
  }

  let ok = true

  isRunning = true
  try {
    await execute(data.code, `[cell ${data.id}]`)
  } catch (error) {
    ok = false
    console.log(report(error))
  }
  isRunning = false
  await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
  postMessage({ type: 'done', id: data.id, ok })
})
