import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { renameWaitsForReaders } from './platform.mjs'

let sink = (text) => process.stderr.write(text)

export const SAID = '[centralu serve] '

export function say(line) {
  sink(`${SAID}${line}\n`)
}

export function logEnd(file) {
  try {
    const last = readFileSync(file, 'utf8').split(SAID).slice(1).at(-1)
    if (last) return `; its log ends with: ${last.trimEnd()}`
  } catch {}
  return `; its output is in ${file}`
}

export function answerLine(write, key, value) {
  if (value.message) say(value.message)
  write(`${JSON.stringify({ v: 1, [key]: value })}\n`)
  return value.ok ? 0 : 1
}

export function sayTo(write) {
  sink = write
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

export function renameRetrying(from, to, { retry = renameWaitsForReaders(), rename = renameSync, sleep = sleepSync, budgetMs = 5_000, now = Date.now, mayTry = null } = {}) {
  let waited = 0
  let blocked = 0
  for (let delay = 10; ; delay = Math.min(delay * 2, 200)) {
    const refusal = mayTry?.()
    if (refusal) throw refusal
    try {
      const t0 = now()
      try {
        return rename(from, to)
      } finally {
        blocked += now() - t0
      }
    } catch (e) {
      if (!retry || !BUSY_CODES.has(e?.code) || waited + delay > budgetMs || blocked > 2 * budgetMs) throw e
    }
    sleep(delay)
    waited += delay
  }
}

export function replaceFile(file, text, { mode = 0o666, flag = 'w', ...rename } = {}) {
  const tmp = `${file}.${process.pid}.tmp`
  const fd = openSync(tmp, flag, mode)
  try {
    writeFileSync(fd, text)
  } finally {
    closeSync(fd)
  }
  try {
    renameRetrying(tmp, file, rename)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

export function runCaptured(command, args, env) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (e) {
      return resolve({ code: null, stdout, stderr: e.message })
    }
    child.stdout.on('data', (b) => (stdout += String(b)))
    child.stderr.on('data', (b) => (stderr += String(b)))
    child.once('error', (e) => resolve({ code: null, stdout, stderr: e.message }))
    child.once('close', (code) => resolve({ code, stdout, stderr }))
  })
}

export function tail(file, n = 15) {
  try {
    return readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-n).join('\n')
  } catch {
    return ''
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function waitUntil(pred, ms) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await pred()) return true
    await sleep(200)
  }
  return pred()
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e?.code === 'EPERM'
  }
}
