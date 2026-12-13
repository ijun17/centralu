import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { systemNow } from './clock.mjs'

export function sleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const t = setTimeout(() => (signal?.removeEventListener('abort', stop), resolve(true)), ms)
    const stop = () => (clearTimeout(t), resolve(false))
    signal?.addEventListener('abort', stop, { once: true })
  })
}

export function alive(pid, unknown = false) {
  if (!Number.isInteger(pid) || pid <= 0) return unknown
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

export function writeJsonAtomic(path, value, space) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, space)}\n`)
  for (let i = 0; ; i++) {
    try {
      renameSync(tmp, path)
      return
    } catch (e) {
      if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) {
        try {
          unlinkSync(tmp)
        } catch {}
        throw e
      }
      const until = systemNow() + 25
      while (systemNow() < until);
    }
  }
}

export async function mapLimit(list, n, fn) {
  const out = new Array(list.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (next < list.length) {
        const i = next++
        out[i] = await fn(list[i], i)
      }
    }),
  )
  return out
}

export const namesRepo = (repo) => typeof repo === 'string' && repo !== ''

export function numberKey(repo, number) {
  if (!namesRepo(repo)) throw new TypeError(`no repository for #${number}`)
  return `${repo.toLowerCase()}#${Number(number)}`
}

export const sameRepo = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()

export const short = (sha) => (sha ? String(sha).slice(0, 7) : '?')
export const utcMinute = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
export const span = (ms) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
export const listSome = (xs, max) => `${xs.slice(0, max).join(', ')}${xs.length > max ? ` and ${xs.length - max} more` : ''}`

export const shellQuote = (s) =>
  /^[\w./:@-]+$/.test(String(s)) ? String(s) : process.platform === 'win32' ? `"${s}"` : `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`
