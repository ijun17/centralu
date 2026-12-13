import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkAppVersion, PLACEHOLDER, ROOT } from './app-version.mjs'

export const GENERATED = 'packages/protocol/src/version.generated.ts'
export const TAURI_CONF = 'apps/desktop/src-tauri/tauri.conf.json'

export function stampedFiles(root = ROOT) {
  const npm = join(root, 'packaging/npm')
  const manifests = readdirSync(npm, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(npm, e.name, 'package.json')))
    .map((e) => `packaging/npm/${e.name}/package.json`)
    .sort()
  return [GENERATED, TAURI_CONF, ...manifests]
}

const GENERATED_LINE = /^export const APP_VERSION: string = '[^'\n]*'$/m
const TOP_VERSION = /^( {2}"version": )"[^"\n]*"/m

export function stampText(path, text, version) {
  const swap = (re, to, what) => {
    if (!re.test(text)) throw new Error(`${path}: no ${what} to stamp`)
    text = text.replace(re, to)
  }
  if (path.replaceAll('\\', '/').endsWith(GENERATED)) {
    swap(GENERATED_LINE, `export const APP_VERSION: string = '${version}'`, "`export const APP_VERSION: string = '…'` line")
    return text
  }
  swap(TOP_VERSION, `$1"${version}"`, 'top-level "version"')
  for (const name of Object.keys(JSON.parse(text).optionalDependencies ?? {})) {
    const key = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    swap(new RegExp(`^( {4}"${key}": )"[^"\\n]*"`, 'm'), `$1"${version}"`, `pin of ${name}`)
  }
  return text
}

export function stampVersion(root, version) {
  if (version !== PLACEHOLDER) checkAppVersion(version)
  const next = stampedFiles(root).map((path) => {
    const before = readFileSync(join(root, path), 'utf8')
    return { path, before, after: stampText(path, before, version) }
  })
  for (const f of next) if (f.after !== f.before) writeFileSync(join(root, f.path), f.after)
  return next.filter((f) => f.after !== f.before).map((f) => f.path)
}

export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

export function holdStamp(root, version, { onStop } = {}) {
  stampVersion(root, version)
  let held = true
  const listeners = STOP_SIGNALS.map((signal) => [signal, () => stop(signal, onStop, restore)])
  const restore = () => {
    if (!held) return
    held = false
    process.off('exit', restore)
    for (const [signal, fn] of listeners) process.off(signal, fn)
    try {
      stampVersion(root, PLACEHOLDER)
    } catch (e) {
      console.error(`could not put ${PLACEHOLDER} back: ${e.message}`)
    }
  }
  process.on('exit', restore)
  for (const [signal, fn] of listeners) process.on(signal, fn)
  return restore
}

function stop(signal, onStop, restore) {
  try {
    onStop?.(signal)
  } finally {
    restore?.()
    process.exit(128 + (osConstants.signals[signal] ?? 1))
  }
}

export async function runSteps(root, version, steps, { stamped = steps.length, env = process.env } = {}) {
  let child = null
  const kill = (signal) => child?.kill(signal)
  const listeners = STOP_SIGNALS.map((signal) => [signal, () => stop(signal, kill, restore)])
  for (const [signal, fn] of listeners) process.on(signal, fn)
  const restore = holdStamp(root, version)
  try {
    for (const [i, [cmd, args]] of steps.entries()) {
      if (i === stamped) restore()
      await new Promise((done, failed) => {
        child = spawn(cmd, args, { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' && !isAbsolute(cmd) })
        child.on('error', failed)
        child.on('exit', (code, signal) => {
          child = null
          if (code === 0) done()
          else failed(new Error(`${cmd} ${args.join(' ')} exited with ${code ?? signal}`))
        })
      })
    }
  } finally {
    restore()
    for (const [signal, fn] of listeners) process.off(signal, fn)
  }
}

export function versionOnlyDirt(root = ROOT) {
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
  const stamped = new Set(stampedFiles(root))
  const lines = status.split('\n').filter(Boolean)
  return lines.filter((line) => {
    const path = line.slice(3)
    if (!/^(?: M|M |MM) /.test(line) || !stamped.has(path)) return true
    let head
    try {
      head = execFileSync('git', ['show', `HEAD:${path}`], { cwd: root, encoding: 'utf8' })
    } catch {
      return true
    }
    const lf = (s) => s.replaceAll('\r\n', '\n')
    try {
      return lf(stampText(path, readFileSync(join(root, path), 'utf8'), PLACEHOLDER)) !== lf(head)
    } catch {
      return true
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2]
  if (!arg || process.argv.length > 3) {
    console.error('usage: stamp-version.mjs <version> | --restore')
    process.exit(2)
  }
  try {
    const changed = stampVersion(ROOT, arg === '--restore' ? PLACEHOLDER : arg)
    console.log(`${arg === '--restore' ? `restored ${PLACEHOLDER} in` : `stamped ${arg} into`} ${changed.length} file(s)`)
  } catch (e) {
    console.error(`stamp-version: ${e.message}`)
    process.exitCode = 1
  }
}
