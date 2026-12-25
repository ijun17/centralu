import { spawn } from 'node:child_process'
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { answerLine, replaceFile, runCaptured, say, sleep, tail, waitUntil } from './serve-util.mjs'
import { isLockWriter, isWriter, isWriterWithin, lockHolder, processStartTime, serveDataDir, startingNow, storeWork } from './serve-files.mjs'
import { POINTER_WORD, managedLauncherScript, parsePointer, remoteLayout } from './serve-install.mjs'
import { detachHow } from './serve-windows.mjs'

export const SWITCH_FILE = 'switch.json'
export const SWITCH_LOCK = 'switch.lock'
export const SWITCH_RUNNER = 'switch.runner'

const CHECK_MS = 30_000
const NO_ANSWER = `it did not answer within ${CHECK_MS / 1000} s`
const HANDOVER_MS = 10_000
const UNREADABLE_ALIVE_MS = 10 * 60_000
const QUIET_STEPS = new Set(['stop', 'backup', 'switch', 'restore_store', 'roll_back'])

const LOCAL_BUILD = /\.local\.\d+$/
const pointer = (v) => (v && POINTER_WORD.test(String(v.version)) && POINTER_WORD.test(String(v.node)) ? { version: v.version, node: v.node } : null)
const line = (p) => `${p.version} ${p.node}\n`

export function decodeSwitch(raw) {
  try {
    const p = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'))
    const to = pointer(p?.to)
    if (!to || typeof p.id !== 'string' || !/^[0-9A-Za-z-]{8,64}$/.test(p.id)) return null
    const by = typeof p.by === 'string' ? p.by.replace(/[^\w .()@-]/g, '').slice(0, 80) : 'another computer'
    const was = { current: pointer(p.was?.current), previous: pointer(p.was?.previous) }
    return { id: p.id, by, to, keep: pointer(p.keep), was, saveStore: p.saveStore === true }
  } catch {
    return null
  }
}

const dataDirArg = (env) => (env.CC_DATA_DIR ? [Buffer.from(env.CC_DATA_DIR, 'utf8').toString('base64url')] : [])
const withDataDir = (env, arg) => (arg ? { ...env, CC_DATA_DIR: Buffer.from(arg, 'base64url').toString('utf8') } : env)

export const clockOf = (at) => (typeof at === 'number' ? new Date(at).toTimeString().slice(0, 5) : 'an unknown time')

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function readSwitch(dataDir) {
  const s = readJson(join(remoteLayout(dataDir).root, SWITCH_FILE))
  return s && typeof s.id === 'string' ? s : null
}

function readPointerFile(file) {
  try {
    return parsePointer(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function lockIsLive(holder, writer = isWriter) {
  if (!holder || !Number.isInteger(holder.pid)) return false
  return isWriterWithin(holder, UNREADABLE_ALIVE_MS, writer)
}

function takeLock(root, id) {
  const file = join(root, SWITCH_LOCK)
  const own = { id, pid: process.pid, started: processStartTime(process.pid), at: Date.now() }
  for (let i = 0; i < 3; i++) {
    try {
      const fd = openSync(file, 'wx')
      try {
        writeSync(fd, JSON.stringify(own))
      } finally {
        closeSync(fd)
      }
      const mine = () => {
        const now = readJson(file)
        return now?.pid === own.pid && now.at === own.at
      }
      const release = () => {
        if (mine()) rmSync(file, { force: true })
      }
      release.touch = () => {
        if (!mine()) return
        own.at = Date.now()
        replaceFile(file, JSON.stringify(own))
      }
      return release
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
    }
    const holder = readJson(file)
    if (holder ? lockIsLive(holder) : youngerThan(file, 5_000)) return null
    const aside = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.stale`
    try {
      renameSync(file, aside)
      rmSync(aside, { force: true })
    } catch {}
  }
  return null
}

function youngerThan(file, ms) {
  try {
    return Date.now() - statSync(file).mtimeMs < ms
  } catch {
    return false
  }
}

function versionPaths(l, v, platform) {
  return {
    node: platform === 'win32' ? join(l.node, `v${v.node}`, 'node.exe') : join(l.node, `v${v.node}`, 'bin', 'node'),
    cli: join(l.versions, v.version, 'node_modules', 'centralu', 'bin', 'centralu.mjs'),
  }
}

function serveOf(l, v, args, env, platform) {
  const { node, cli } = versionPaths(l, v, platform)
  return runCaptured(node, [cli, 'serve', ...args], { ...env, CENTRALU_MANAGED: '1' })
}

function lastLine(stdout, pick) {
  for (const l of String(stdout).split(/\r?\n/).reverse()) {
    if (!l.trim().startsWith('{')) continue
    try {
      const o = JSON.parse(l)
      if (o?.v === 1 && pick(o) !== undefined) return pick(o)
    } catch {}
  }
  return undefined
}

export function hostLogTail(dataDir) {
  const text = tail(join(dataDir, 'host.log'), 12)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' / ')
  return text.length > 600 ? `…${text.slice(-600)}` : text
}

export function setPointers(dataDir, current, previous, platform = process.platform) {
  const l = remoteLayout(dataDir)
  const launcher = join(l.bin, platform === 'win32' ? 'centralu.cmd' : 'centralu')
  if (!current) {
    for (const f of [l.previous, l.current, launcher]) rmSync(f, { force: true })
    return
  }
  for (const v of [current, previous].filter(Boolean)) {
    if (!existsSync(join(l.versions, v.version, 'install.json')) || !existsSync(join(l.node, `v${v.node}`))) throw new Error(`Centralu ${v.version} on Node ${v.node} is not there`)
  }
  if (!existsSync(launcher)) {
    mkdirSync(l.bin, { recursive: true })
    replaceFile(launcher, managedLauncherScript(platform), { mode: 0o755 })
  }
  if (previous) replaceFile(l.previous, line(previous))
  else rmSync(l.previous, { force: true })
  replaceFile(l.current, line(current))
}

export function prune(dataDir) {
  const l = remoteLayout(dataDir)
  const keep = [readPointerFile(l.current), readPointerFile(l.previous), readPointerFile(join(l.root, SWITCH_RUNNER))].filter(Boolean)
  const removed = []
  const left = []
  const sweep = (dir, kept, named = true) => {
    let names = []
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      if (kept(name) || (name.startsWith('.') && !name.startsWith('.replaced-'))) continue
      try {
        rmSync(join(dir, name), { recursive: true, force: true })
        if (named && !name.startsWith('.')) removed.push(name)
      } catch {
        if (named) left.push(name)
      }
    }
  }
  sweep(l.versions, (n) => keep.some((p) => p.version === n))
  sweep(l.root, (n) => !n.startsWith('.replaced-'))
  sweep(l.node, (n) => keep.some((p) => `v${p.node}` === n))
  sweep(join(l.root, 'store-backup'), (n) => keep.some((p) => p.version === n), false)
  return { removed, left }
}

const STORE_FILES = ['store.db', 'store.db-wal', 'store.db-shm']

export function storeBackup(dataDir, owner, before) {
  const dir = join(remoteLayout(dataDir).root, 'store-backup')
  const partial = join(dir, `.partial-${process.pid}`)
  mkdirSync(dir, { recursive: true })
  rmSync(partial, { recursive: true, force: true })
  try {
    mkdirSync(partial, { recursive: true })
    const files = STORE_FILES.filter((f) => existsSync(join(dataDir, f)))
    for (const f of files) cpSync(join(dataDir, f), join(partial, f))
    writeFileSync(join(partial, 'backup.json'), JSON.stringify({ owner, before, files, at: new Date().toISOString() }, null, 2) + '\n')
    rmSync(join(dir, owner), { recursive: true, force: true })
    renameSync(partial, join(dir, owner))
  } finally {
    rmSync(partial, { recursive: true, force: true })
  }
}

export function storeRestore(dataDir, owner) {
  const dir = join(remoteLayout(dataDir).root, 'store-backup', owner)
  const meta = readJson(join(dir, 'backup.json'))
  if (meta?.owner !== owner || !Array.isArray(meta.files)) return false
  for (const f of STORE_FILES) rmSync(join(dataDir, f), { force: true })
  for (const f of meta.files.filter((f) => STORE_FILES.includes(f))) cpSync(join(dir, f), join(dataDir, f))
  return true
}

function switchWork(dataDir, state, { env, platform, touch = () => {} }) {
  const l = remoteLayout(dataDir)
  const file = join(l.root, SWITCH_FILE)
  const write = (patch) => {
    Object.assign(state, patch, { at: Date.now() })
    replaceFile(file, `${JSON.stringify(state)}\n`)
    return state
  }
  const step = (s) => write({ step: s })
  const from = state.was.current
  const to = state.to

  const stopWith = async (v) => {
    const r = await serveOf(l, v, ['--stop'], { ...env, CENTRALU_STOP_BY: 'hub', CENTRALU_STOP_FOR: 'update' }, platform)
    const stop = lastLine(r.stdout, (o) => o.stop)
    if (!stop) return { ok: false, wasRunning: false, message: r.stderr.trim().split(/\r?\n/).at(-1) || `serve --stop gave no answer (exit ${r.code})` }
    return { ok: stop.ok === true, wasRunning: stop.wasRunning === true, message: typeof stop.message === 'string' ? stop.message : null }
  }

  const known = new Map()
  const startKnown = new Map()
  const mayAnswer = () => startingNow(dataDir, startKnown) || isLockWriter(lockHolder(dataDir), known)
  const hear = async (asker, version, ms = CHECK_MS) => {
    let until = Date.now() + ms
    for (;;) {
      const r = await serveOf(l, asker, ['--connection'], env, platform)
      const said = lastLine(r.stdout, (o) => (typeof o.port === 'number' ? o : undefined))
      if (said?.hostRunning === true && (version === null || said.version === version)) return { ok: true }
      if (said?.hostRunning === true && typeof said.version === 'string') return { ok: false, other: said.version }
      if (storeWork(dataDir, known)) {
        touch()
        until = Date.now() + Math.max(ms, 5_000)
      } else if (!mayAnswer()) return { ok: false }
      if (Date.now() >= until) return { ok: false }
      await sleep(1_000)
    }
  }

  const startAndCheck = async (v, [startStep, checkStep] = ['start', 'check']) => {
    for (let stopped = 0; ; stopped++) {
      step(startStep)
      const r = await serveOf(l, v, ['--detach'], env, platform)
      const detach = lastLine(r.stdout, (o) => o.detach)
      if (detach?.ok === false && detach.reason === 'wmi_blocked') return { why: null, unchecked: detach.message ?? 'WMI is blocked' }
      const failed = detach?.ok === false && detach.reason !== 'starting' ? (detach.message ?? 'it did not start') : !detach ? r.stderr.trim().split(/\r?\n/).at(-1) || `serve --detach gave no answer (exit ${r.code})` : null
      if (checkStep) step(checkStep)
      const heard = await hear(v, v.version, failed ? 5_000 : CHECK_MS)
      if (heard.ok) return { why: null }
      if (!heard.other) return { why: failed ?? NO_ANSWER }
      if (stopped === 2) return { why: `Centralu ${heard.other} answered there instead; something started it again during the switch` }
      write({ startedMeanwhile: heard.other })
      await stopWith(from && heard.other === from.version ? from : v)
    }
  }

  const putBack = async (why, extra = {}) => {
    write({ step: 'roll_back', why })
    const log = hostLogTail(dataDir)
    const stop = await stopWith(readPointerFile(l.current) ?? to)
    const stopFailed = stop.ok ? null : stop.message
    try {
      setPointers(dataDir, from, state.was.previous, platform)
      if (state.saveStore && from) storeRestore(dataDir, from.version)
      if (state.wasRunning !== false) {
        if (from) {
          const back = await startAndCheck(from, ['restart', null])
          if (back.why) throw new Error(back.why === NO_ANSWER ? `${NO_ANSWER} either` : back.why)
        } else {
          await startNpm(dataDir, env, platform)
          if (!(await hear(to, null)).ok) throw new Error(`${NO_ANSWER} either`)
        }
      }
    } catch (err) {
      return write({ outcome: 'failed', stage: 'put_back', why, putBackWhy: err.message, stopFailed, log, ...extra })
    }
    return write({ outcome: 'put_back', why, log, ...extra })
  }

  return { step, write, stopWith, hear, startAndCheck, putBack, from, to }
}

function startNpm(dataDir, env, platform) {
  const win = platform === 'win32'
  const launcher = join(dataDir, 'bin', win ? 'centralu.cmd' : 'centralu')
  if (!existsSync(launcher)) throw new Error('the Centralu that ran before has no launcher in the data folder')
  return new Promise((resolve, reject) => {
    const child = spawn(win ? `"${launcher}"` : launcher, ['serve', '--detach'], { env, stdio: 'ignore', shell: win, windowsHide: true })
    child.once('error', reject)
    child.once('close', () => resolve())
  })
}

export async function runSwitcher({ dataDir, params, env, platform = process.platform, onLocked = () => {} }) {
  const l = remoteLayout(dataDir)
  mkdirSync(l.root, { recursive: true })
  const release = takeLock(l.root, params.id)
  if (!release) return null
  try {
    const last = readSwitch(dataDir)
    if (last?.id === params.id && last.outcome) return null
    const state = { v: 1, ...params, from: params.was.current, step: 'stop', startedAt: Date.now(), pid: process.pid, started: processStartTime(process.pid) }
    const w = switchWork(dataDir, state, { env, platform, touch: release.touch })
    w.write({})
    onLocked(state)
    const { from, to } = w
    const stop = await w.stopWith(from ?? to)
    if (!stop.ok) return w.write({ outcome: 'failed', stage: 'stop', why: stop.message ?? 'no reason given' })
    w.write({ wasRunning: stop.wasRunning })
    if (params.saveStore && from) {
      w.step('backup')
      try {
        storeBackup(dataDir, from.version, to.version)
      } catch (err) {
        if (stop.wasRunning) await w.startAndCheck(from, ['restart', null])
        return w.write({ outcome: 'failed', stage: 'backup', why: err.message })
      }
    }
    w.step('switch')
    try {
      setPointers(dataDir, to, params.keep, platform)
    } catch (err) {
      return await w.putBack(err.message)
    }
    let started = await w.startAndCheck(to)
    let restored = false
    if (started.why && !params.saveStore && LOCAL_BUILD.test(from?.version ?? '') && !LOCAL_BUILD.test(to.version)) {
      w.step('restore_store')
      await w.stopWith(to)
      if (storeRestore(dataDir, to.version)) {
        restored = true
        started = await w.startAndCheck(to)
      }
    }
    if (started.why) return await w.putBack(started.why)
    return finishDone(dataDir, w, { ...(restored ? { restored } : {}), ...(started.unchecked ? { unchecked: started.unchecked } : {}) })
  } finally {
    release()
  }
}

function finishDone(dataDir, w, extra = {}) {
  w.step('prune')
  let pruned = { removed: [], left: [] }
  try {
    pruned = prune(dataDir)
  } catch {}
  return w.write({ outcome: 'done', ...pruned, ...extra })
}

export async function reconcile(dataDir, { env, platform = process.platform, start }) {
  const s = readSwitch(dataDir)
  if (!s || s.outcome) return s
  const l = remoteLayout(dataDir)
  if (lockIsLive(readJson(join(l.root, SWITCH_LOCK)))) return s
  const release = takeLock(l.root, s.id)
  if (!release) return readSwitch(dataDir)
  try {
    const again = readSwitch(dataDir)
    if (!again || again.outcome) return again
    const w = switchWork(dataDir, again, { env, platform, touch: release.touch })
    if (again.step === 'prune') return finishDone(dataDir, w, { interrupted: true })
    const now = readPointerFile(l.current)
    const back = ['roll_back', 'restart'].includes(again.step)
    const old = again.was.current
    if (now && (back || ['switch', 'start', 'check'].includes(again.step))) {
      const own = back ? old?.version : again.to.version
      const left = (typeof again.at === 'number' ? again.at : 0) + (again.step === 'start' || again.step === 'restart' ? 2 : 1) * CHECK_MS - Date.now()
      const heard = own ? await w.hear(now, own, now.version === own ? Math.max(0, left) : 0) : { ok: false }
      if (heard.ok && now.version === own) {
        return back ? w.write({ outcome: 'put_back', why: again.why ?? 'interrupted', interrupted: true }) : finishDone(dataDir, w, { interrupted: true })
      }
      const other = heard.ok ? own : heard.other
      if (other && !(back && other === again.to.version)) {
        const why = `Centralu ${other} was started there during the switch`
        if (old && other === old.version) {
          setPointers(dataDir, old, again.was.previous, platform)
          return w.write({ outcome: 'put_back', why, kept: other, interrupted: true })
        }
        return w.write({ outcome: 'failed', stage: 'kept', why, kept: other, interrupted: true })
      }
    }
    if (again.step === 'stop' || again.step === 'backup') {
      w.write({ outcome: 'failed', stage: 'interrupted', why: 'interrupted before the switch', interrupted: true })
      const now = readPointerFile(l.current)
      if (start && now) await w.startAndCheck(now, ['restart', null])
      return again
    }
    if (!start) again.wasRunning = false
    return await w.putBack(again.why ?? 'interrupted', { interrupted: true })
  } finally {
    release()
  }
}

export async function beforeHostStart({ dataDir, env, version, platform = process.platform }) {
  const s = readSwitch(dataDir)
  if (!s || s.outcome) return { go: true }
  const l = remoteLayout(dataDir)
  if (lockIsLive(readJson(join(l.root, SWITCH_LOCK)))) return QUIET_STEPS.has(s.step) ? { go: false, by: s.by, startedAt: s.startedAt } : { go: true }
  await reconcile(dataDir, { env, platform, start: false })
  const now = readPointerFile(l.current)
  if (env.CENTRALU_MANAGED === '1' && now && now.version !== version) return { go: false, rerun: now }
  return { go: true }
}

function switchingMessage(gate) {
  return `an update from ${gate.by} started at ${clockOf(gate.startedAt)} is switching versions here; no host starts until it ends`
}

export async function gateHostStart({ env, home, version, detach, platform = process.platform, write = (s) => process.stdout.write(s) }) {
  const dataDir = serveDataDir(env, home)
  const gate = await beforeHostStart({ dataDir, env, version, platform })
  if (gate.go) return null
  if (gate.rerun) return rerunAs(dataDir, gate.rerun, process.argv.slice(2), env, platform)
  const message = switchingMessage(gate)
  if (detach) return answerLine(write, 'detach', { ok: false, how: detachHow(platform, env), reason: 'switching', by: gate.by, startedAt: gate.startedAt, message })
  say(message)
  return 1
}

export function rerunAs(dataDir, v, args, env, platform = process.platform) {
  const { node, cli } = versionPaths(remoteLayout(dataDir), v, platform)
  return new Promise((resolve) => {
    const child = spawn(node, [cli, ...args], { env: { ...env, CENTRALU_MANAGED: '1' }, stdio: 'inherit', windowsHide: true })
    child.once('error', () => resolve(1))
    child.once('close', (code) => resolve(code ?? 1))
  })
}

export const RUNNER_ENV = 'CENTRALU_SWITCH_RUNNER'

export async function runSwitch({ env, home, raw, cliPath, execPath = process.execPath, platform = process.platform, start, write = (s) => process.stdout.write(s) }) {
  const params = decodeSwitch(raw)
  if (!params) return answerLine(write, 'switch', { ok: false, reason: 'params', message: 'this is not a switch serve --switch can read' })
  const dataDir = serveDataDir(env, home)
  const l = remoteLayout(dataDir)
  mkdirSync(l.root, { recursive: true })
  await reconcile(dataDir, { env, platform, start: false })
  const heldThere = () => {
    const s = readSwitch(dataDir)
    const own = [readJson(join(l.root, SWITCH_LOCK)), s].find((held) => held?.id === params.id)
    if (own) return answerLine(write, 'switch', { ok: true, id: params.id, pid: own.pid })
    return answerLine(write, 'switch', { ok: false, reason: 'busy', by: s?.by ?? null, startedAt: s?.startedAt ?? null, message: `another switch runs there${s ? `, from ${s.by} since ${clockOf(s.startedAt)}` : ''}` })
  }
  if (lockIsLive(readJson(join(l.root, SWITCH_LOCK)))) return heldThere()
  const runner = parsePointer(env[RUNNER_ENV])
  if (runner) replaceFile(join(l.root, SWITCH_RUNNER), line(runner))
  const startOutside = start ?? (await import('./serve-detach.mjs')).startDetached
  const created = await startOutside({ how: detachHow(platform, env), execPath, args: [cliPath, 'serve', '--switch-run', raw, ...dataDirArg(env)], env: { ...env, CENTRALU_MANAGED: '1' }, cwd: dataDir })
  if (created.ok && (await waitUntil(() => readSwitch(dataDir)?.id === params.id, HANDOVER_MS))) {
    return answerLine(write, 'switch', { ok: true, id: params.id, pid: readSwitch(dataDir).pid })
  }
  if (created.ok && readSwitch(dataDir)?.id !== params.id) await created.stop?.()
  let said = false
  await runSwitcher({
    dataDir,
    params,
    env,
    platform,
    onLocked: () => {
      said = true
      answerLine(write, 'switch', { ok: true, id: params.id, pid: process.pid, inSession: true })
    },
  })
  return said ? 0 : heldThere()
}

export async function runSwitchRun({ env, home, raw, dataDir: dataArg = null, platform = process.platform }) {
  const params = decodeSwitch(raw)
  if (!params) return 2
  const runEnv = withDataDir(env, dataArg)
  const done = await runSwitcher({ dataDir: serveDataDir(runEnv, home), params, env: runEnv, platform })
  return done ? 0 : 1
}

export async function runSwitchStatus({ env, home, seen = null, platform = process.platform, write = (s) => process.stdout.write(s) }) {
  const dataDir = serveDataDir(env, home)
  let s = await reconcile(dataDir, { env, platform, start: true })
  if (s && seen && s.id === seen && s.outcome && !s.seen) {
    s = { ...s, seen: true }
    replaceFile(join(remoteLayout(dataDir).root, SWITCH_FILE), `${JSON.stringify(s)}\n`)
  }
  write(`${JSON.stringify({ v: 1, switchStatus: s })}\n`)
  return 0
}
