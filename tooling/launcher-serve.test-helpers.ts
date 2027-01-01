import { afterEach, expect, vi } from 'vitest'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, copyFileSync, cpSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { bundleHostScript, bundleInfoText } from '../packages/agent-host/scripts/bundle-host.mjs'
import { buildId } from '../packages/agent-host/scripts/build-id.mjs'
import { readCredentialFile } from '../packages/agent-host/src/lifecycle/serve-credentials.js'
import { createRequire } from 'node:module'
import { type KeyObject } from 'node:crypto'
import { LINK_AUTH_MARKER, linkAddress, linkTranscript, parseLinkPublicKey, signLink, verifyLink } from '../packages/agent-host/src/transport/link-keys.js'
import {
  detachHow,
  LOCK_GRACE_MS,
  readServeState,
  SERVE_STATE_FILE,
} from '../packaging/npm/centralu/bin/serve.mjs'
import { removeTree } from '../packages/agent-host/src/temp-dir.test-helpers.js'
import { TEST_HOST_ENV } from '../packages/agent-host/src/updates/updates.test-helpers.js'




type Answer = Record<string, any>
export const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const CLI = join(ROOT, 'packaging/npm/centralu/bin/centralu.mjs')

export const SOURCE_HOST = join(ROOT, 'packages/agent-host/src/main.ts')

export const POSIX = process.platform !== 'win32'


export const dirs: string[] = []

export const started: ChildProcess[] = []

export const tempDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'cc-serve-')))
  dirs.push(d)
  return d
}


export function cliEnv(dataDir: string): NodeJS.ProcessEnv {
  return { ...process.env, CC_DATA_DIR: dataDir, CENTRALU_HOST_ENTRY: SOURCE_HOST, ...TEST_HOST_ENV, CENTRALU_SIGNIN_TASK: 'off' }
}


export function serve(dataDir: string, args: string[]) {
  const child = spawn(process.execPath, [CLI, 'serve', ...args], { cwd: ROOT, env: cliEnv(dataDir), stdio: ['ignore', 'pipe', 'pipe'] })
  started.push(child)
  const out = { stdout: '', stderr: '' }
  child.stdout.on('data', (b) => (out.stdout += String(b)))
  child.stderr.on('data', (b) => (out.stderr += String(b)))
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
  const until = (pattern: RegExp) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (pattern.test(out.stderr)) {
          child.stderr.off('data', check)
          resolve()
        }
      }
      child.stderr.on('data', check)
      child.once('exit', () => (pattern.test(out.stderr) ? resolve() : reject(new Error(`serve exited before ${pattern}:\n${out.stderr}`))))
      check()
    })
  return { child, out, exited, until }
}


export function serveHostCredentials(dataDir: string) {
  return { token: String(readServeState(dataDir).key), fullCredentials: () => readCredentialFile(join(dataDir, SERVE_STATE_FILE), (f) => readFileSync(f, 'utf8')).full }
}


export async function connection(dataDir: string, extra: NodeJS.ProcessEnv = {}): Promise<Record<string, unknown>> {
  const stdout = await new Promise<string>((resolve, reject) =>
    execFile(process.execPath, [CLI, 'serve', '--connection'], { cwd: ROOT, env: { ...cliEnv(dataDir), ...extra } }, (err, out) =>
      err ? reject(new Error(err.message, { cause: err })) : resolve(out),
    ),
  )
  const lines = stdout.trim().split('\n')
  expect(lines).toHaveLength(1)
  return JSON.parse(lines[0]!) as Record<string, unknown>
}


export async function hello(port: number, token: string): Promise<Record<string, unknown>> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION }))
      ws.onmessage = (ev) => resolve(JSON.parse(String(ev.data)) as Record<string, unknown>)
      ws.onclose = (ev) => reject(new Error(`closed ${ev.code}`))
    })
  } finally {
    ws.close()
  }
}


export async function keyLink(port: number, hubPrivate: KeyObject, hub: string, keyId: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const nonce = Buffer.alloc(24, 7).toString('base64url')
  const waiting = new Map<string, (f: Answer) => void>()
  let resolveClosed: (code: number) => void = () => {}
  const closed = new Promise<number>((r) => (resolveClosed = r))
  const first = await new Promise<string>((resolve) => {
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'prove', nonce, key: keyId }))
    ws.onmessage = (ev) => {
      const f = JSON.parse(String(ev.data)) as Answer
      if (f.kind === 'proof') {
        const t = linkTranscript({ hubNonce: nonce, hostNonce: f.hostNonce, hostKey: f.hostKey, hubKey: hub, keyId, address: linkAddress(port)! })
        if (!t || !verifyLink('host', parseLinkPublicKey(f.hostKey)!, t, f.sig)) return resolve('host did not sign')
        ws.send(JSON.stringify({ kind: 'hello', token: LINK_AUTH_MARKER, protocolVersion: PROTOCOL_VERSION, auth: { key: keyId, sig: signLink('hub', hubPrivate, t) } }))
      } else if (f.kind === 'res' && typeof f.id === 'string') waiting.get(f.id)?.(f)
      else resolve(String(f.kind))
    }
    ws.onclose = (ev) => {
      resolveClosed(ev.code)
      resolve(`closed ${ev.code}`)
    }
  })
  let n = 0
  const call = (method: string) =>
    new Promise<unknown>((resolve, reject) => {
      const id = `k${++n}`
      waiting.set(id, (f) => (f.ok ? resolve(f.result) : reject(new Error(String(f.error?.message)))))
      ws.send(JSON.stringify({ kind: 'rpc', id, method, params: {} }))
    })
  return { first, call, closed, close: () => ws.close() }
}


export async function askHost(port: number, token: string, method: string, params: unknown = {}): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION }))
      ws.onmessage = (ev) => {
        const f = JSON.parse(String(ev.data)) as Answer
        if (f.kind === 'hello_ok') ws.send(JSON.stringify({ kind: 'rpc', id: 'q1', method, params }))
        else if (f.kind === 'res' && f.id === 'q1') {
          if (f.ok) resolve(f.result)
          else reject(new Error(String(f.error?.message)))
        }
      }
      ws.onclose = (ev) => reject(new Error(`closed ${ev.code}`))
    })
  } finally {
    ws.close()
  }
}


export async function cli(dataDir: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return await new Promise<{ code: number | null; line: Answer; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'serve', ...args], { cwd: ROOT, env: { ...cliEnv(dataDir), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (b) => (stdout += String(b)))
    child.stderr.on('data', (b) => (stderr += String(b)))
    child.once('error', reject)
    child.once('close', (code) => {
      try {
        resolve({ code, line: JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Answer, stderr })
      } catch {
        reject(new Error(`no JSON line on stdout (exit ${code}):\n${stdout}\n${stderr}`))
      }
    })
  })
}



export const serveCli = cli

export const serveConnection = connection


export async function shippedHost(): Promise<{ entry: string; dir: string }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cc-shipped-host-')))
  try {
    const id = buildId(ROOT)
    await bundleHostScript({ root: ROOT, outfile: join(dir, 'main.mjs'), buildId: id })
    writeFileSync(join(dir, 'bundle-info.json'), bundleInfoText({ root: ROOT, buildId: id }))
    copyFileSync(join(ROOT, 'packages/protocol/src/schema/schema.sql'), join(dir, 'schema.sql'))
    cpSync(join(ROOT, 'packages/agent-host/app-template'), join(dir, 'app-template'), { recursive: true })
    const fromHost = createRequire(join(ROOT, 'packages/agent-host/package.json'))
    mkdirSync(join(dir, 'node_modules'))
    for (const name of NATIVE_ADDONS) symlinkSync(dirname(fromHost.resolve(`${name}/package.json`)), join(dir, 'node_modules', name), 'junction')
    return { entry: join(dir, 'main.mjs'), dir }
  } catch (e) {
    await removeShippedHost(dir)
    throw e
  }
}


export const NATIVE_ADDONS = ['better-sqlite3', 'node-pty'] as const


export async function removeShippedHost(dir: string) {
  for (const name of NATIVE_ADDONS) {
    try {
      unlinkSync(join(dir, 'node_modules', name))
    } catch {}
  }
  await removeTree(dir)
}


export const HOW = detachHow(process.platform, process.env) as 'setsid' | 'wsl' | 'wmi'


export const fakeClock = () => vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })

export const pastTheGrace = () => vi.setSystemTime(Date.now() + LOCK_GRACE_MS + 1)

export function useServeHarness(): void {
  afterEach(async () => {
    for (const c of started.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
    await Promise.all(dirs.splice(0).map(removeTree))
  })

  afterEach(() => {
    vi.useRealTimers()
  })
}
