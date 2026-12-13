import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fakeExe, fakeNodeExe } from '../fake-exe.test-helpers.js'
import { pinnedRuntime, sha256, type FakePackage } from './fake-registry.test-helpers.js'
import type { RemoteRuntime } from '../machines/machines.test-helpers.js'
import { PS_PREAMBLE, type RemoteCommand, type RemoteRun } from './tunnel.js'

export const WIN_NODE_V = '24.21.0'
export const WIN_NODE_FILE = `node-v${WIN_NODE_V}-win-x64.zip`

export const FAKE_SSH_MARK = 'fake ssh: '

const SSH = `const r = require('node:child_process').spawnSync(process.argv.at(-1), { shell: true, stdio: 'inherit', cwd: process.env.USERPROFILE })
if (r.error || r.status === null) console.error(${JSON.stringify(FAKE_SSH_MARK)} + (r.error ? r.error.message : 'the command was ended by ' + r.signal))
process.exit(r.status ?? 1)
`

export function windowsRemoteSsh(dir: string): string {
  return fakeExe(dir, 'ssh', SSH)
}

export async function windowsNodeZip(): Promise<Buffer> {
  const top = `node-v${WIN_NODE_V}-win-x64`
  const dir = mkdtempSync(join(tmpdir(), 'cc-node-zip-'))
  try {
    mkdirSync(join(dir, top))
    writeFileSync(join(dir, top, 'node.exe'), fakeNodeExe())
    writeFileSync(join(dir, top, 'LICENSE'), 'MIT')
    writeFileSync(join(dir, top, 'npm.cmd'), 'a Node install carries npm, which the remote does not keep')
    await promisify(execFile)(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', 'node.zip', top], { cwd: dir })
    return readFileSync(join(dir, 'node.zip'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function windowsRuntime(zip: Buffer): RemoteRuntime {
  return pinnedRuntime('win32-x64', WIN_NODE_V, WIN_NODE_FILE, sha256(zip))
}

export const SWITCH_MARK = "// serve --switch is the real launcher's here (fake-registry.test-helpers.ts fakeServe)\n"

export function nodeWithoutEnv(dataDir: string): void {
  const nodes = join(dataDir, 'remote', 'node')
  for (const v of existsSync(nodes) ? readdirSync(nodes) : []) writeFileSync(join(nodes, v, 'node.exe.target'), `${process.execPath}\n`)
}

export function windowsRemoteEnv(home: string, over: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  const set = { USERPROFILE: home, HOME: home, CC_DATA_DIR: join(home, '.centralu'), CC_FAKE_NODE: process.execPath, ...over }
  for (const k of Object.keys(env)) if (Object.keys(set).some((s) => s.toLowerCase() === k.toLowerCase())) delete env[k]
  return { ...env, ...set }
}

export function windowsPackages(version: string, centralu: { mjs: string; serve: string; switcher?: boolean }, hostOnly: boolean): FakePackage[] {
  const switcher: Record<string, string> = centralu.switcher ? { 'bin/serve-switch.mjs': SWITCH_MARK } : {}
  return [
    { name: 'centralu', version, files: { 'package.json': JSON.stringify({ name: 'centralu', version }), 'bin/centralu.mjs': centralu.mjs, 'bin/serve.mjs': centralu.serve, ...switcher } },
    {
      name: '@centralu/win32-x64',
      version,
      files: { 'package.json': JSON.stringify({ name: '@centralu/win32-x64', version }), 'Centralu/resources/host/main.mjs': 'export {}\n', 'Centralu/centralu.exe': 'the window, which a remote never runs' },
    },
    ...(hostOnly ? [{ name: '@centralu/host-win32-x64', version, files: { 'package.json': JSON.stringify({ name: '@centralu/host-win32-x64', version }), 'host/main.mjs': 'export {}\n' } }] : []),
  ]
}

export function remoteScriptText(c: RemoteCommand): string {
  const encoded = /-EncodedCommand (\S+)/.exec(typeof c === 'string' ? c : c.command)?.[1]
  let script = encoded ? Buffer.from(encoded, 'base64').toString('utf16le') : typeof c === 'string' ? c : c.command
  if (typeof c !== 'string') script = Buffer.from(c.stdin.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64').toString('utf8')
  if (script.startsWith(PS_PREAMBLE)) script = script.slice(PS_PREAMBLE.length)
  const line = script.replace(/\s+/g, ' ').trim()
  return line.length > 160 ? `${line.slice(0, 160)}…` : line
}

export function clixmlErrors(stderr: string): string {
  const errors = [...stderr.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) =>
    m[1]!.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
  )
  const plain = stderr.replace(/<Objs[\s\S]*?<\/Objs>/g, '').replace(/^#< CLIXML\r?$/gm, '').trim()
  return [plain, errors.join('')].filter(Boolean).join('\n')
}

export function pwsh7ModulePath(dir: string): string {
  const mod = join(dir, 'pwsh7', 'Modules')
  for (const [name, guid, cmdlets] of [
    ['Microsoft.PowerShell.Utility', '1da87e53-152b-403e-98dc-74d7b4d63d59', ['Get-FileHash', 'ConvertTo-Json', 'ConvertFrom-Json', 'Invoke-WebRequest', 'Invoke-RestMethod']],
    ['Microsoft.PowerShell.Archive', 'eb74e8da-9ae2-482a-a648-e96550fb8733', ['Expand-Archive', 'Compress-Archive']],
    ['CimCmdlets', 'fb6cc51d-c096-4b38-b78d-0fed6277e8d0', ['Invoke-CimMethod', 'Get-CimInstance']],
    ['Microsoft.PowerShell.Management', 'eefcb906-b326-4e99-9f54-8b4bb6ef3c6d', ['Get-Process', 'Get-ChildItem']],
  ] as const) {
    mkdirSync(join(mod, name), { recursive: true })
    writeFileSync(
      join(mod, name, `${name}.psd1`),
      `@{ ModuleVersion = '7.0.0.0'; GUID = '${guid}'; CompatiblePSEditions = @('Core'); PowerShellVersion = '7.0'; RootModule = '${name}.dll'; CmdletsToExport = @(${cmdlets.map((c) => `'${c}'`).join(', ')}) }\r\n`,
    )
  }
  return [mod, join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', 'Modules'), process.env.PSModulePath ?? ''].join(';')
}

export function diedSilently(r: RemoteRun): boolean {
  const said = clixmlErrors(r.stderr)
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '' && !l.startsWith(FAKE_SSH_MARK))
  return r.code !== 0 && r.stdout.trim() === '' && said.length === 0
}

export async function execThroughSilentDeath(
  exec: (c: RemoteCommand) => Promise<RemoteRun>,
  command: RemoteCommand,
  o: { attempts?: number; onDied?: (r: RemoteRun, attempt: number) => void } = {},
): Promise<RemoteRun> {
  const attempts = o.attempts ?? 3
  for (let attempt = 1; ; attempt++) {
    const r = await exec(command)
    if (attempt >= attempts || !diedSilently(r)) return r
    o.onDied?.(r, attempt)
  }
}
