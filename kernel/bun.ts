/**
 * Persistent TypeScript and JavaScript kernel for the codecell mod, on Bun.
 *
 * Speaks the protocol described in python.py, on the descriptors bun.sh sets up.
 * Cells run in a Worker, so one that never yields can still be stopped; its
 * variables go with it.
 */
import {
  createReadStream,
  fstatSync,
  ftruncateSync,
  openSync,
  readSync,
  writeSync,
} from 'node:fs'
import { createInterface } from 'node:readline'

const OUTPUT_LIMIT = 30_000 // bytes returned to the model per cell

const outputPath = process.env.CODECELL_OUTPUT!
const isJob = Boolean(process.env.CODECELL_JOB)
const captured = openSync(outputPath, 'r+')

delete process.env.CODECELL_OUTPUT
delete process.env.CODECELL_JOB

type Stopped = 'timeout' | 'interrupted'
type Cell = { id: number; timeout: number; used: number }

let cell: Cell | undefined
let worker = startWorker()
const waiting = new Set<number>()

function send(message: object) {
  const bytes = Buffer.from(`${JSON.stringify(message)}\n`)

  for (let at = 0; at < bytes.length; ) at += writeSync(3, bytes, at)
}

function read(from: number, length: number) {
  const bytes = Buffer.alloc(length)

  return bytes.toString('utf8', 0, readSync(captured, bytes, 0, length, from))
}

/** `lost`: the worker was replaced. Its note tells the model, the field tells the mod. */
function finish(ok: boolean, lost?: { note: string; stopped?: Stopped }) {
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
    output: text + (lost?.note ?? ''),
    ok,
    size,
    stopped: lost?.stopped,
    lost: lost !== undefined,
  })
  cell = undefined
  waiting.clear()
}

function startWorker() {
  const started = new Worker(new URL('./bun-worker.ts', import.meta.url).href)

  started.onmessage = ({ data }) => {
    if (started !== worker) return
    if (data.type === 'done') return finish(data.ok)
    waiting.add(data.id)
    send(data)
  }
  // process.exit() in a cell, or an error nothing caught.
  started.addEventListener('close', () => {
    if (started !== worker) return
    worker = startWorker()
    finish(true, { note: 'The code ended its interpreter. Variables are lost.\n' })
  })
  return started
}

function stop(why: Stopped) {
  if (!cell) return

  const old = worker
  const reason = why === 'timeout' ? `time limit of ${cell.timeout} s` : 'interrupted'

  worker = startWorker()
  old.terminate()
  finish(false, {
    note: `Stopped: ${reason}.${isJob ? '' : ' Variables are lost.'}\n`,
    stopped: why,
  })
}

// Time spent waiting on tools does not count.
let last = performance.now()

setInterval(() => {
  const now = performance.now()

  if (cell && waiting.size === 0) cell.used += now - last
  last = now
  if (cell && cell.used > cell.timeout * 1000) stop('timeout')
}, 100)

createInterface({ input: createReadStream('', { fd: 4 }) })
  .on('line', line => {
    const request = JSON.parse(line)

    if (request.type === 'interrupt') return stop('interrupted')
    if (request.type === 'result') waiting.delete(request.id)
    if (request.type === 'exec')
      cell = { id: request.id, timeout: request.timeout, used: 0 }
    worker.postMessage(request)
  })
  .on('close', () => process.exit(0)) // the mod is gone

send({ type: 'ready', output: isJob ? outputPath : undefined })
