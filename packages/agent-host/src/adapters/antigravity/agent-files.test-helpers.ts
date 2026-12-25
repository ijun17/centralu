import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NormalizedEvent, PermissionPreset } from '@cc/protocol'
import type { AgentProcess, CreateSessionOpts } from '../contract.js'
import { loadRecording, type Recording } from '../frames/replay.test-helpers.js'
import { agyHome, INSTALL_MARKER, ownerTag, type AgyHome } from './agent-files.js'
import { AGY_RELEASE, type AgyArchive } from './release.js'

export const TEST_ARCHIVE: AgyArchive = AGY_RELEASE.archives['darwin-aarch64']

export function tempData(): { dir: string; home: AgyHome; done(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'cc-agy-'))
  return { dir, home: agyHome(dir, AGY_RELEASE.version), done: () => rmSync(dir, { recursive: true, force: true }) }
}

export function fakeInstall(home: AgyHome, archive: AgyArchive = TEST_ARCHIVE, version: string = AGY_RELEASE.version): void {
  mkdirSync(home.versionDir, { recursive: true })
  for (const f of archive.files) writeFileSync(join(home.versionDir, f), 'stand-in')
  writeFileSync(
    join(home.versionDir, INSTALL_MARKER),
    JSON.stringify({ version, sha256: archive.sha256, url: archive.url, command: archive.command, args: archive.args, files: archive.files }),
  )
}

export const uninstall = (home: AgyHome) => rmSync(home.versionDir, { recursive: true })

export function fakeInstallVersion(home: AgyHome, version: string, archive: AgyArchive, legacyMarker = false): AgyHome {
  const versionHome = { root: home.root, versionDir: join(home.root, version), geminiHome: home.geminiHome }
  mkdirSync(versionHome.versionDir, { recursive: true })
  for (const f of archive.files) writeFileSync(join(versionHome.versionDir, f), 'stand-in')
  const marker = legacyMarker
    ? { version, sha256: archive.sha256, url: archive.url }
    : { version, sha256: archive.sha256, url: archive.url, command: archive.command, args: archive.args, files: archive.files }
  writeFileSync(join(versionHome.versionDir, INSTALL_MARKER), JSON.stringify(marker))
  return versionHome
}

export function makeFolder(parent: string, sub: string): void {
  mkdirSync(join(parent, sub), { recursive: true })
}

export function fakeSignIn(home: AgyHome): void {
  const dir = join(home.geminiHome, 'antigravity-acp')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ auth: { type: 'oauth-personal' } }))
  writeFileSync(join(dir, 'acp_token.json'), '{"decoy": true}')
}

export function fakeKeychainSignIn(home: AgyHome): void {
  const dir = join(home.geminiHome, 'antigravity-acp')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ auth: { type: 'oauth-personal' } }))
}

export const tokenPath = (home: AgyHome) => join(home.geminiHome, 'antigravity-acp', 'acp_token.json')

export const leftovers = (home: AgyHome, prefix: string) => (existsSync(home.root) ? readdirSync(home.root).filter((n) => n.startsWith(prefix)) : [])

export const inFolder = (path: string) => (existsSync(path) ? readdirSync(path) : [])

export const exists = (path: string) => existsSync(path)
export const modeOf = (path: string) => statSync(path).mode & 0o777
export const inVersion = (home: AgyHome, name: string) => join(home.versionDir, name)
export const inRoot = (home: AgyHome, name: string) => join(home.root, name)

export const folder = (path: string) => mkdirSync(path, { recursive: true })
export const write = (path: string, text: string) => writeFileSync(path, text)
export const chmodPath = (path: string, mode: number) => chmodSync(path, mode)
export const linkTo = (target: string, link: string) => symlinkSync(target, link, 'dir')
export const pathIn = (...parts: string[]) => join(...parts)
export const relativeTo = (path: string) => relative(process.cwd(), path)
export const isAbsolutePath = (path: string) => isAbsolute(path)

const hosts: (() => Promise<void>)[] = []

export function otherHost(): { tag: string; end(): Promise<void> } {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'], { stdio: ['pipe', 'ignore', 'ignore'] })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const end = async () => {
    child.stdin.end()
    await exited
  }
  hosts.push(end)
  return { tag: ownerTag(child.pid ?? 0), end }
}

export async function endHosts(): Promise<void> {
  for (const end of hosts.splice(0)) await end()
}

export function agyRecording(name: string, version = '1.4.3'): Recording {
  return loadRecording(fileURLToPath(new URL(`./recordings/antigravity-${version}/${name}.jsonl`, import.meta.url)))
}

export type Driven = {
  events: NormalizedEvent[]
  event(pick: (e: NormalizedEvent) => boolean): Promise<NormalizedEvent>
}

export function driven(): Driven & { emit(e: NormalizedEvent): void } {
  const events: NormalizedEvent[] = []
  const waiting: { pick(e: NormalizedEvent): boolean; resolve(e: NormalizedEvent): void }[] = []
  return {
    events,
    emit(e) {
      events.push(e)
      for (const w of [...waiting]) if (w.pick(e)) {
        waiting.splice(waiting.indexOf(w), 1)
        w.resolve(e)
      }
    },
    event(pick) {
      const seen = events.find(pick)
      return seen ? Promise.resolve(seen) : new Promise((resolve) => waiting.push({ pick, resolve }))
    },
  }
}

export const turnEnded = (e: NormalizedEvent) => e.type === 'turn_complete' || e.type === 'error' || (e.type === 'state_change' && e.state === 'waiting_input')

export function sessionOpts(sessionId: string, preset: PermissionPreset = 'ask', more: Partial<CreateSessionOpts> = {}): CreateSessionOpts {
  return { sessionId, cwd: '/work', permissionPreset: preset, projectTrusted: true, ...more }
}

export function sentFrames(proc: AgentProcess): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = []
  let buffer = ''
  proc.stdin.on('data', (d: Buffer) => {
    buffer += String(d)
    let n
    while ((n = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, n)
      buffer = buffer.slice(n + 1)
      if (line.trim()) frames.push(JSON.parse(line) as Record<string, unknown>)
    }
  })
  return frames
}

export function runBrowser(browser: string, url: string): Promise<number | null> {
  const argv = browser.includes('%s') ? shlexSplit(browser).map((a) => a.replace('%s', url)) : [browser, url]
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: 'ignore', windowsHide: true })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code))
  })
}

function shlexSplit(text: string): string[] {
  const out: string[] = []
  let word: string | null = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) throw new Error(`unclosed quote in ${text}`)
      word = (word ?? '') + text.slice(i + 1, end)
      i = end
    } else if (c === '\\') {
      word = (word ?? '') + (text[++i] ?? '')
    } else if (c === ' ' || c === '\t') {
      if (word !== null) out.push(word)
      word = null
    } else {
      word = (word ?? '') + c
    }
  }
  if (word !== null) out.push(word)
  return out
}

export const HOST_TEST_PLATFORM = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'
export const HOST_TEST_ARCHIVE: AgyArchive =
  AGY_RELEASE.archives[HOST_TEST_PLATFORM === 'win32' ? 'windows-x86_64' : HOST_TEST_PLATFORM === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64']
