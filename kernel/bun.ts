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
  openSync,
  readSync,
  utimesSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'

const OUTPUT_LIMIT = 30_000 // bytes returned to the model per cell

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

function finish(ok: boolean, end?: { note: string; stopped?: Stopped }) {
  if (!cell) return

  const { size } = fstatSync(captured)
  const half = OUTPUT_LIMIT / 2
  const text =
    size <= OUTPUT_LIMIT
      ? read(0, size)
      : `${read(0, half)}\n... [${size - 2 * half} bytes cut; print less] ...\n${read(size - half, half)}`

  ftruncateSync(captured, 0)
  send({
    type: 'done',
    id: cell.id,
    output: text + (end?.note ?? ''),
    ok,
    size,
    stopped: end?.stopped,
    lost: end !== undefined,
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
  if (data?.type === 'done' && data.id === cell?.id) return finish(data.ok)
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
