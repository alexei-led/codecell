/**
 * Persistent TypeScript and JavaScript kernel for the code-tool mod, on Bun.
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
  unlinkSync,
  writeSync,
} from 'node:fs'
import { createInterface } from 'node:readline'

const OUTPUT_LIMIT = 30_000 // bytes returned to the model per cell

const outputPath = process.env.CODE_TOOL_OUTPUT!
const isJob = Boolean(process.env.CODE_TOOL_JOB)
const captured = openSync(outputPath, 'r+')

// Only a job's file keeps its name while the cell runs.
if (!isJob) unlinkSync(outputPath)
delete process.env.CODE_TOOL_OUTPUT
delete process.env.CODE_TOOL_JOB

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

function finish(ok: boolean, note = '', stopped?: Stopped) {
  if (!cell) return

  const { size } = fstatSync(captured)
  const half = OUTPUT_LIMIT / 2
  const text =
    size <= OUTPUT_LIMIT
      ? read(0, size)
      : `${read(0, half)}\n... [${size - 2 * half} bytes cut; print less] ...\n${read(size - half, half)}`

  ftruncateSync(captured, 0)
  if (isJob) unlinkSync(outputPath)
  send({ type: 'done', id: cell.id, output: text + note, ok, size, stopped })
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
    finish(true, 'The code ended its interpreter. Variables are lost.\n')
  })
  return started
}

function stop(why: Stopped) {
  if (!cell) return

  const old = worker
  const reason = why === 'timeout' ? `time limit of ${cell.timeout} s` : 'interrupted'

  worker = startWorker()
  old.terminate()
  finish(false, `Stopped: ${reason}.${isJob ? '' : ' Variables are lost.'}\n`, why)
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
