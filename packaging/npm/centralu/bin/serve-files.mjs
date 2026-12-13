import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { isAlive, renameRetrying, replaceFile, sleepSync } from './serve-util.mjs'
import { CREDENTIAL_ID_RE, PAIR_LABEL_RE } from './serve-args.mjs'
import { parseLinkPublicKey } from './serve-keys.mjs'
import { windowsPowershell } from './serve-windows.mjs'

export const SERVE_STATE_FILE = 'serve.json'

const LEGACY_LABEL = 'legacy'

export function verifierOf(credential) {
  return createHash('sha256').update(credential).digest('hex')
}

export function limitedOf(key) {
  return `ccl1:${createHmac('sha256', key).update('centralu limited token v1').digest('base64url')}`
}

export const SERVE_LOG_FILE = 'serve.log'

export const SERVE_PID_FILE = 'serve.pid'

export const SERVE_LOGS_KEPT = 3

export function rotateServeLog(log, kept = SERVE_LOGS_KEPT, rename = renameRetrying) {
  if (!existsSync(log)) return
  for (let i = kept - 1; i >= 1; i--) {
    try {
      renameSync(`${log}.${i}`, `${log}.${i + 1}`)
    } catch {}
  }
  try {
    rename(log, `${log}.1`)
  } catch (e) {
    if (e?.code === 'ENOENT') return
    try {
      rmSync(log, { force: true, maxRetries: 5 })
    } catch {}
  }
}

export const SERVE_STOPPED_FILE = 'stopped.json'

export function markStopped(dataDir, by, now = Date.now()) {
  try {
    replaceFile(join(dataDir, SERVE_STOPPED_FILE), `${JSON.stringify({ v: 1, by, at: now })}\n`)
  } catch {}
}

export function readStopped(dataDir) {
  let text
  try {
    text = readFileSync(join(dataDir, SERVE_STOPPED_FILE), 'utf8')
  } catch {
    return null
  }
  let o = null
  try {
    o = JSON.parse(text)
  } catch {}
  return { by: o?.by === 'quit' ? 'quit' : 'stop', at: typeof o?.at === 'number' && Number.isFinite(o.at) ? o.at : null }
}

export const SERVE_STARTING_DIR = 'serve-starting'

export const STARTING_MAX_MS = 120_000

const startingFile = (dataDir, pid) => join(dataDir, SERVE_STARTING_DIR, `${pid}.json`)

export function markStarting(dataDir, pid = process.pid, startOf = processStartTime, now = Date.now()) {
  try {
    mkdirSync(join(dataDir, SERVE_STARTING_DIR), { recursive: true })
    replaceFile(startingFile(dataDir, pid), `${JSON.stringify({ pid, started: startOf(pid), at: now })}\n`)
  } catch {}
}

export function clearStarting(dataDir, pid = process.pid) {
  try {
    rmSync(startingFile(dataDir, pid), { force: true })
  } catch {}
}

export function readStarting(dataDir) {
  let names = []
  try {
    names = readdirSync(join(dataDir, SERVE_STARTING_DIR)).filter((n) => /^\d+\.json$/.test(n))
  } catch {
    return []
  }
  return names.flatMap((n) => {
    try {
      const r = parseLockHolder(readFileSync(join(dataDir, SERVE_STARTING_DIR, n), 'utf8'))
      return r ? [r] : []
    } catch {
      return []
    }
  })
}

export function liveStarts(dataDir, known = new Map(), { maxAgeMs = STARTING_MAX_MS, now = Date.now(), startOf = processStartTime, createdAt = processCreatedAt, writer = (r) => isWriter(r, startOf, createdAt) } = {}) {
  return readStarting(dataDir).filter((r) => {
    if (typeof r.at === 'number' && now - r.at > maxAgeMs) return false
    const key = `${r.pid}:${r.started}:${r.at}`
    if (!known.has(key)) known.set(key, isWriterWithin(r, maxAgeMs, writer))
    return known.get(key) === true && isAlive(r.pid)
  })
}

export function startingNow(dataDir, known = new Map(), o = {}) {
  return liveStarts(dataDir, known, o).length > 0
}

export function serveDataDir(env, home) {
  return env.CC_DATA_DIR || join(home, '.centralu')
}

export function readServeState(dataDir, { tries = 5, sleep = sleepSync } = {}) {
  const file = join(dataDir, SERVE_STATE_FILE)
  for (let i = 1; ; i++) {
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (e) {
      if (e?.code === 'ENOENT' || i >= tries) return null
      sleep(10 * i)
      continue
    }
    const state = parseServeState(raw)
    if (state || i >= tries) return state
    sleep(10 * i)
  }
}

function parseServeState(raw) {
  try {
    const v = JSON.parse(raw)
    const port = Number.isInteger(v?.port) && v.port >= 1 && v.port <= 65535 ? v.port : null
    if (v?.v !== 2) {
      if (typeof v?.token !== 'string' || v.token.length < 32) return null
      return { v: 1, token: v.token, proofKey: v.token, port, key: null, full: [], keys: [] }
    }
    if (typeof v.key !== 'string' || v.key.length < 32) return null
    const full = (Array.isArray(v.full) ? v.full : []).filter((e) => isListedEntry(e)).map((e) => ({ id: e.id, label: e.label, verifier: e.verifier, created: Number.isFinite(e.created) ? e.created : 0, ...(PAIRED_VIA.includes(e.via) ? { via: e.via } : {}), ...(e.replaced === true ? { replaced: true } : {}) }))
    const keys = (Array.isArray(v.keys) ? v.keys : []).filter((e) => isKeyEntry(e)).map((e) => ({ id: e.id, label: e.label, publicKey: e.publicKey, created: Number.isFinite(e.created) ? e.created : 0, via: 'pair-key', ...(e.replaced === true ? { replaced: true } : {}) }))
    return { v: 2, key: v.key, port, full, keys, token: limitedOf(v.key), proofKey: v.key }
  } catch {
    return null
  }
}

function isListedEntry(e) {
  return typeof e?.id === 'string' && CREDENTIAL_ID_RE.test(e.id) && typeof e.label === 'string' && PAIR_LABEL_RE.test(e.label) && typeof e.verifier === 'string' && /^[0-9a-f]{64}$/.test(e.verifier)
}

function isKeyEntry(e) {
  return typeof e?.id === 'string' && CREDENTIAL_ID_RE.test(e.id) && typeof e.label === 'string' && PAIR_LABEL_RE.test(e.label) && parseLinkPublicKey(e.publicKey) !== null
}

function stateFile(state) {
  return { v: 2, key: state.key, port: state.port, full: state.full, ...(state.keys?.length ? { keys: state.keys } : {}) }
}

function mint() {
  return { token: randomBytes(32).toString('base64url'), id: randomBytes(4).toString('hex') }
}

export function ensureServeState(dataDir, platform = process.platform, now = Date.now()) {
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, SERVE_STATE_FILE)
  if (!existsSync(file)) {
    try {
      writePrivate(file, { v: 2, key: randomBytes(32).toString('base64url'), port: null, full: [] }, 'wx')
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
    }
  }
  let state = readServeState(dataDir)
  if (!state) throw noState(file)
  if (state.v === 1) {
    state = changeServeState(dataDir, (s) =>
      s.v === 1
        ? { v: 2, key: randomBytes(32).toString('base64url'), port: s.port, full: [{ id: randomBytes(4).toString('hex'), label: LEGACY_LABEL, verifier: verifierOf(s.token), created: now }], keys: [] }
        : s,
      platform,
    )
  }
  keepPrivate(file, platform)
  return state
}

export function noState(file, read = readFileSync) {
  try {
    read(file)
  } catch (e) {
    if (e?.code === 'EACCES' || e?.code === 'EPERM') {
      return new Error(`${file} cannot be read by this user (${e.code}). Give this user read and write access to it again (on Linux and macOS: chmod 600 ${file}) and run again; do not move it aside.`)
    }
    if (e?.code === 'ENOENT') return new Error(`${file} is missing`)
  }
  return new Error(`${file} exists but is not a serve state file. Move it aside and run again.`)
}

export const STATE_LOCK_STALE_MS = 10_000

export const STATE_LOCK_MARGIN_MS = 2_000

export function changeServeState(dataDir, change, platform = process.platform, { sleep = sleepSync, nowMs = Date.now, clock = () => performance.now(), read = readFileSync } = {}) {
  const file = join(dataDir, SERVE_STATE_FILE)
  const lock = `${file}.lock`
  const mine = randomBytes(8).toString('hex')
  for (let i = 0; ; i++) {
    try {
      const fd = openSync(lock, 'wx', 0o600)
      try {
        writeSync(fd, mine)
      } finally {
        closeSync(fd)
      }
      break
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
      try {
        if (Math.abs(nowMs() - statSync(lock).mtimeMs) > STATE_LOCK_STALE_MS) takeOverStale(lock, mine, nowMs)
      } catch {}
      if (i >= 480) throw new Error(`${lock} is held by another serve; try again`)
      sleep(25)
    }
  }
  const took = clock()
  const held = () => {
    try {
      return read(lock, 'utf8') === mine
    } catch {
      return false
    }
  }
  const mayWrite = () => {
    if (clock() - took >= STATE_LOCK_STALE_MS - STATE_LOCK_MARGIN_MS) return new Error(`${lock} was held too long by this serve to write safely; nothing was written, try again`)
    if (!held()) return new Error(`${lock} was taken over while this serve held it; nothing was written, try again`)
    return null
  }
  try {
    const before = readServeState(dataDir)
    if (!before) throw noState(file)
    const after = change(before)
    if (after !== before) {
      const refusal = mayWrite()
      if (refusal) throw refusal
      replacePrivate(file, stateFile(after), platform, { mayTry: mayWrite })
    }
    return after !== before ? parseServeState(JSON.stringify(stateFile(after))) : before
  } finally {
    releaseLock(lock, mine, { read })
  }
}

function releaseLock(lock, mine, { read = readFileSync, rename = renameSync, link = linkSync, rm = rmSync } = {}) {
  const aside = `${lock}.${mine}.release`
  try {
    renameRetrying(lock, aside, { rename, budgetMs: 1_000 })
  } catch {
    return
  }
  let found = null
  try {
    found = read(aside, 'utf8')
  } catch {}
  if (found !== mine) putBack(aside, lock, link)
  try {
    rm(aside, { force: true })
  } catch {}
}

function takeOverStale(lock, mine, nowMs) {
  const aside = `${lock}.${mine}.stale`
  renameSync(lock, aside)
  let stale = true
  try {
    stale = Math.abs(nowMs() - statSync(aside).mtimeMs) > STATE_LOCK_STALE_MS
  } catch {}
  if (!stale) putBack(aside, lock, linkSync)
  rmSync(aside, { force: true })
}

function putBack(aside, lock, link) {
  try {
    link(aside, lock)
  } catch {}
}

const PAIRED_VIA = ['pair', 'window', 'handover']

export function pairServe(dataDir, label, platform = process.platform, now = Date.now(), via = 'pair') {
  ensureServeState(dataDir, platform, now)
  const { token, id } = mint()
  const state = changeServeState(dataDir, (s) => ({
    ...s,
    full: [
      ...s.full.filter((e) => e.label !== label && !(takesLegacyPlace(label) && e.label === LEGACY_LABEL)),
      { id, label, verifier: verifierOf(token), created: now, via, ...(s.full.some((e) => e.label === label && e.via !== via) ? { replaced: true } : {}) },
    ],
  }), platform)
  return { token, id, state }
}

function takesLegacyPlace(label) {
  return label === 'window' || label.startsWith('hub:')
}

export function pairKeyServe(dataDir, label, publicKey, platform = process.platform, now = Date.now()) {
  if (!parseLinkPublicKey(publicKey)) throw new Error('A refused public key is never written')
  ensureServeState(dataDir, platform)
  let entry = null
  const state = changeServeState(dataDir, (s) => {
    const before = s.keys.find((k) => k.label === label)
    const shared = before !== undefined && (s.keys.some((k) => k !== before && k.id === before.id) || s.full.some((e) => e.id === before.id))
    if (before && before.publicKey === publicKey && !shared) {
      entry = before
      return s
    }
    entry = { id: freshId(s), label, publicKey, created: now, via: 'pair-key', ...(before ? { replaced: true } : {}) }
    return { ...s, keys: [...s.keys.filter((k) => k.label !== label), entry] }
  }, platform)
  return { entry, state }
}

function freshId(state) {
  for (;;) {
    const id = randomBytes(4).toString('hex')
    if (!state.full.some((e) => e.id === id) && !state.keys.some((k) => k.id === id)) return id
  }
}

export function dropVerifierUnder(dataDir, label, platform = process.platform) {
  return changeServeState(dataDir, (s) => (s.full.some((e) => e.label === label) ? { ...s, full: s.full.filter((e) => e.label !== label) } : s), platform)
}

export function revokeServe(dataDir, id, platform = process.platform) {
  let found = false
  changeServeState(dataDir, (s) => {
    found = s.full.some((e) => e.id === id) || s.keys.some((k) => k.id === id)
    return found ? { ...s, full: s.full.filter((e) => e.id !== id), keys: s.keys.filter((k) => k.id !== id) } : s
  }, platform)
  return found
}

export function recordServePort(dataDir, port, platform = process.platform) {
  changeServeState(dataDir, (s) => (s.port === port ? s : { ...s, port }), platform)
}

export function rotateServeToken(dataDir, platform = process.platform) {
  ensureServeState(dataDir, platform)
  return changeServeState(dataDir, (s) => ({ ...s, key: randomBytes(32).toString('base64url'), full: [], keys: [] }), platform)
}

function writePrivate(file, value, flag) {
  const fd = openSync(file, flag, 0o600)
  try {
    writeSync(fd, `${JSON.stringify(value)}\n`)
  } finally {
    closeSync(fd)
  }
}

function replacePrivate(file, value, platform, rename = {}) {
  replaceFile(file, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx', ...rename })
  keepPrivate(file, platform)
}

function keepPrivate(file, platform) {
  if (platform === 'win32') return
  if ((statSync(file).mode & 0o777) !== 0o600) chmodSync(file, 0o600)
}

export function readServePid(dataDir) {
  try {
    const v = JSON.parse(readFileSync(join(dataDir, SERVE_PID_FILE), 'utf8'))
    return Number.isInteger(v?.pid) && v.pid > 0 ? { pid: v.pid, hostPid: Number.isInteger(v.hostPid) ? v.hostPid : null, port: v.port ?? null } : null
  } catch {
    return null
  }
}

export function removeServePid(dataDir, pid) {
  if (readServePid(dataDir)?.pid !== pid) return
  try {
    rmSync(join(dataDir, SERVE_PID_FILE), { force: true })
  } catch {}
}

export function heldHere(probe, dataDir, startOf = processStartTime, portRecorded = true) {
  if (probe.running) return true
  if (!probe.unproven || !portRecorded) return false
  return lockHolderIsAlive(dataDir, startOf) && startedByServe(dataDir)
}

export function startedByServe(dataDir) {
  return lockHolder(dataDir)?.by === 'serve'
}

export function holderWho(by) {
  return { app: 'the Centralu window on this machine', keeper: "Centralu's keeper on this machine", serve: 'another centralu serve' }[by] ?? 'probably the Centralu app on this machine'
}

export function foreignHolder(dataDir) {
  const holder = lockHolder(dataDir)
  return holder && isAlive(holder.pid) && !startedByServe(dataDir) ? holder : null
}

export function lockHolderIsAlive(dataDir, startOf = processStartTime, createdAt = processCreatedAt) {
  return isWriter(lockHolder(dataDir), startOf, createdAt) === true
}

export function isLockWriter(holder, known = new Map(), writer = isWriter) {
  if (!holder || !isAlive(holder.pid)) return false
  const key = `${holder.pid}:${holder.started}:${holder.at}`
  if (!known.has(key)) known.set(key, writer(holder))
  return isWriterWithin(holder, STARTING_MAX_MS, () => known.get(key))
}

export function isWriter(holder, startOf = processStartTime, createdAt = processCreatedAt) {
  if (!holder || !isAlive(holder.pid)) return false
  if (holder.started) return startOf(holder.pid) === holder.started
  if (holder.at === undefined || holder.at > Date.now()) return false
  const created = createdAt(holder.pid)
  return created === null ? null : created <= holder.at + CLOCK_TICK_MS
}

export function isWriterWithin(holder, maxAgeMs, writer = isWriter) {
  const w = writer(holder)
  return w === null ? typeof holder?.at === 'number' && Date.now() - holder.at < maxAgeMs : w === true
}

const CLOCK_TICK_MS = 16

function parseLockHolder(text) {
  try {
    const v = JSON.parse(text)
    if (!Number.isInteger(v?.pid) || v.pid <= 0) return null
    const by = v.by === 'app' || v.by === 'keeper' || v.by === 'serve' ? v.by : null
    const store = parseStoreWork(v.store)
    return { pid: v.pid, started: typeof v.started === 'string' ? v.started : null, ...(Number.isFinite(v.at) ? { at: v.at } : {}), ...(by ? { by } : {}), ...(store ? { store } : {}) }
  } catch {
    return null
  }
}

function parseStoreWork(w) {
  if (w?.doing !== 'copy' && w?.doing !== 'update') return null
  if (!Number.isInteger(w.step) || !Number.isFinite(w.bytes) || w.bytes < 0 || !Number.isFinite(w.since)) return null
  return { doing: w.doing, step: w.step, bytes: w.bytes, since: w.since }
}

export function storeWork(dataDir, known = new Map(), writer = isWriter) {
  const h = lockHolder(dataDir)
  return h?.store && isLockWriter(h, known, writer) ? h.store : null
}

export function storeWorkText(work) {
  return work.doing === 'copy' ? 'copying its data before an update' : 'updating its data for the new version'
}

export function processStartTime(pid) {
  if (process.platform === 'win32') return null
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {
    return null
  }
}

export function processCreatedAt(pid) {
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync(windowsPowershell('wmi', process.env), ['-NoProfile', '-NonInteractive', '-Command', `([DateTimeOffset][Diagnostics.Process]::GetProcessById(${pid}).StartTime).ToUnixTimeMilliseconds()`], { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const ms = Number(out.trim())
    return Number.isFinite(ms) && ms > 0 ? ms : null
  } catch {
    return null
  }
}

export function lockHolder(dataDir) {
  try {
    return parseLockHolder(readFileSync(join(dataDir, 'host.lock'), 'utf8'))
  } catch {
    return null
  }
}

export function lockHolderPid(dataDir) {
  try {
    return parseLockHolder(readFileSync(join(dataDir, 'host.lock'), 'utf8'))?.pid ?? null
  } catch {
    return null
  }
}
