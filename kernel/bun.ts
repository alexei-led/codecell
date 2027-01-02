/**
 * Persistent TypeScript and JavaScript kernel for the codecell mod, on Bun.
 *
 * Speaks the protocol described in python.py, on the descriptors bun.sh sets up.
 * Cells run in a Worker, so one that never yields can still be stopped. That ends the
 * kernel, since the variables go with the worker.
 */
import {
  createReadStream,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'

const OUTPUT_LIMIT = 20_000 // bytes returned to the model per cell
// Bytes of a cut output that go to a file: an endless loop prints more.
const WHOLE_LIMIT = 10_000_000

const outputPath = process.env.CODECELL_OUTPUT!
const isJob = Boolean(process.env.CODECELL_JOB)
const captured = openSync(outputPath, 'r+')

delete process.env.CODECELL_OUTPUT
delete process.env.CODECELL_JOB

type Stopped = 'timeout' | 'interrupted'
type Cell = { id: number; timeout: number; used: number }

let cell: Cell | undefined
const worker = new Worker(new URL('./bun-worker.ts', import.meta.url).href)
const waiting = new Set<number>()

function send(message: object) {
  const bytes = Buffer.from(`${JSON.stringify(message)}\n`)

  for (let at = 0; at < bytes.length; ) at += writeSync(3, bytes, at)
}

function read(from: number, length: number) {
  const bytes = Buffer.alloc(length)

  return bytes.toString('utf8', 0, readSync(captured, bytes, 0, length, from))
}

/**
 * The start and the end of a long output. All of it goes to a file, `name`, unless
 * there is none: the folder it would be in goes with the kernel.
 */
function shorten(size: number, name?: string) {
  const half = OUTPUT_LIMIT / 2
  let cut = `${size - 2 * half} bytes cut`

  if (name && size <= WHOLE_LIMIT)
    try {
      // A job's own folder goes with it, and the model reads the file later. start.sh
      // deletes a folder of this name after some days.
      const folder = isJob ? mkdtempSync(`${dirname(tmpdir())}/codecell.`) : tmpdir()
      const whole = `${folder}/${name}`
      const bytes = Buffer.alloc(size)
      const lineAt = (end: number) => {
        let line = 1

        for (let at = 0; at < end; at++) if (bytes[at] === 10) line++
        return line
      }

      readSync(captured, bytes, 0, size, 0)
      writeFileSync(whole, bytes)
      cut += `, lines ${lineAt(half)} to ${lineAt(size - half - 1)}. All of it is in ${whole}: search that, do not run the code again`
    } catch {
      // The cell can have deleted the folder.
    }
  return `${read(0, half)}\n... [${cut}] ...\n${read(size - half, half)}`
}

function finish(ok: boolean, end?: { note: string; stopped?: Stopped }, error?: string) {
  if (!cell) return

  const { size } = fstatSync(captured)
  const text =
    size <= OUTPUT_LIMIT
      ? read(0, size)
      : shorten(size, end && !isJob ? undefined : `cell-${cell.id}.txt`)

  ftruncateSync(captured, 0)
  send({
    type: 'done',
    id: cell.id,
    output: text + (end?.note ?? ''),
    ok,
    size,
    stopped: end?.stopped,
    lost: end !== undefined,
    error,
  })
  cell = undefined
  waiting.clear()
}

/** Ends the cell and the kernel: the variables were the worker's. */
function end(ok: boolean, why: string, stopped?: Stopped): never {
  finish(ok, { note: `${why}${isJob ? '' : ' Variables are lost.'}\n`, stopped })
  process.exit(0)
}

function stop(why: Stopped) {
  if (!cell) return
  end(
    false,
    `Stopped: ${why === 'timeout' ? `time limit of ${cell.timeout} s` : 'interrupted'}.`,
    why,
  )
}

/** start.sh deletes folders that nobody used for days, and so do some systems. */
function keepTempFolder() {
  const folder = tmpdir()

  try {
    if (existsSync(folder)) utimesSync(folder, new Date(), new Date())
    else mkdirSync(folder, 0o700)
  } catch {}
}

worker.onmessage = ({ data }) => {
  if (data?.type === 'done' && data.id === cell?.id)
    return finish(data.ok, undefined, data.error)
  if (data?.type !== 'call') return // a cell's own postMessage
  waiting.add(data.id)
  send(data)
}
worker.addEventListener('close', ({ code }) =>
  end(
    code === 0,
    `The code ended its interpreter${code ? ` with exit code ${code}` : ''}.`,
  ),
)

// Time spent waiting on tools does not count.
let last = performance.now()

setInterval(() => {
  const now = performance.now()

  if (cell && waiting.size === 0) cell.used += now - last
  last = now
  if (cell && cell.used > cell.timeout * 1000) stop('timeout')
}, 100)

function receive(line: string) {
  const request = JSON.parse(line)

  if (request.type === 'interrupt') return stop('interrupted')
  if (request.type === 'result') waiting.delete(request.id)
  if (request.type === 'exec') {
    keepTempFolder()
    cell = { id: request.id, timeout: request.timeout, used: 0 }
  }
  worker.postMessage(request)
}

// Not node:readline: it also ends a line at U+2028, which JSON text can hold.
let pieces: string[] = []

createReadStream('', { fd: 4, encoding: 'utf8' })
  .on('data', chunk => {
    const [rest = '', ...next] = String(chunk).split('\n')

    pieces.push(rest)
    for (const piece of next) {
      receive(pieces.join(''))
      pieces = [piece]
    }
  })
  .on('close', () => process.exit(0)) // the mod is gone

send({
  type: 'ready',
  output: isJob ? outputPath : undefined,
  version: Bun.version,
  path: process.execPath,
})
