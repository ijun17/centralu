import type { OsChild } from '../os/port.js'
import { realOs } from '../os/real.js'
import { oneLineText, type StoreWork, storeWorkOf } from '@cc/protocol'
import { createHash } from 'node:crypto'
import { asObj, tryParseJson } from '../kernel/json-value.js'
import { createConnection, createServer } from 'node:net'
import { hostname } from 'node:os'
import type { InstallSource, RemoteShell } from '@cc/protocol'
import { Tail } from '../kernel/stream-text.js'
import { endChild, runSsh, SshRunFailure, type SshExpectedLine, type SshRunResult } from './ssh-run.js'
import { isHostCrash, NodeTooOld } from './node-floor.js'
import { CONNECT_FAILED } from './away.js'
import { systemTool } from '../os.js'
import { newLinkKey, parseLinkPublicKey, type LinkKeyPair } from '../transport/link-keys.js'
import type { LinkAuth } from '../transport/link-proof.js'
import { durationText, sleep } from '../timing.js'

export type ConnectionLine = {
  v: number
  port: number
  hostKey?: string
  keyId?: string
  others?: RemoteCredential[]
  pairedAs?: string
  version: string
  protocolVersion: number
  dataDir: string
  hostRunning: boolean
  install?: RemoteInstall
  autostart?: RemoteAutostart
  mark?: string
  stopped?: RemoteStop
  starting?: StoreWork
}

export type RemoteCredential = { id: string; label: string; created: number; replaced: boolean; gone?: boolean; check?: string; publicKey?: string }

export type RemoteStop = { by: 'stop' | 'quit'; at: number | null }

export type RemoteAutostart = { on: boolean; how: 'systemd' | 'task' | null; linger: boolean | null }

export type RemoteInstall = {
  managed: boolean
  current: { version: string; node: string; source?: InstallSource } | null
  previous: { version: string; node: string; source?: InstallSource } | null
  node: string | null
  lastSwitch?: { id: string; ended: boolean; seen: boolean } | null
}

export type HostStart = { how: 'detached' | 'link_bound'; note: string | null }

export type RemoteRun = { code: number | null; stdout: string; stderr: string }

export type Endpoint = {
  url: string
  auth: LinkAuth | null
  line: ConnectionLine
  localPort: number
}

const linkAuthOf = ({ hostKey, keyId }: ConnectionLine, key: LinkKeyPair, port: number): LinkAuth | null => (hostKey && keyId ? { key, keyId, hostKey, port } : null)

export type MarkCheck = { known: boolean; claim(mark: string): void }

export interface Tunnel {
  open(marks?: MarkCheck): Promise<Endpoint>
  mark?(withinMs: number): Promise<string | null>
  startHost?(): Promise<HostStart>
  exec?(command: RemoteCommand): Promise<RemoteRun>
  onDown(listener: (reason: string) => void): void
  close(): Promise<void>
}

export function parseConnectionLine(stdout: string, spec?: RemoteSpec): ConnectionLine {
  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = tryParseJson(lines[i]!)
    if (raw === undefined) continue
    const o = raw as Partial<ConnectionLine>
    if (o && typeof o === 'object' && typeof o.v === 'number') {
      if (o.v !== 1) throw new Error(`The remote's Centralu speaks connection format ${o.v}; update Centralu on this computer`)
      if (typeof o.port !== 'number' || typeof o.protocolVersion !== 'number') {
        throw new Error('The remote answered with an incomplete connection line')
      }
      const install = parseInstall((o as { install?: unknown }).install)
      const autostart = parseAutostart((o as { autostart?: unknown }).autostart)
      return {
        v: 1,
        port: o.port,
        ...(parseLinkPublicKey(o.hostKey) && typeof o.keyId === 'string' && /^[0-9a-f]{8}$/.test(o.keyId) ? { hostKey: o.hostKey, keyId: o.keyId } : {}),
        ...othersOf((o as { others?: unknown }).others),
        version: typeof o.version === 'string' ? o.version : 'unknown',
        protocolVersion: o.protocolVersion,
        dataDir: typeof o.dataDir === 'string' ? o.dataDir : '',
        hostRunning: o.hostRunning === true,
        ...(install ? { install } : {}),
        ...(autostart ? { autostart } : {}),
        ...stoppedOf((o as { stopped?: unknown }).stopped),
        ...startingOf((o as { starting?: unknown }).starting),
        ...computerMarkOf(asObj(raw).limited),
      }
    }
  }
  throw new Error(`The remote did not print a connection line; its Centralu may predate \`${shimNames(spec).centralu} serve\` (update it there: ${npmInstall(spec)})`)
}

function othersOf(raw: unknown): { others?: RemoteCredential[] } {
  const others = credentialsOf(raw)
  return others ? { others } : {}
}

export function credentialsOf(raw: unknown): RemoteCredential[] | null {
  if (!Array.isArray(raw)) return null
  return raw.flatMap((e: unknown) => {
    const o = asObj(e)
    if (typeof o.id !== 'string' || !/^[0-9a-f]{8}$/.test(o.id) || typeof o.label !== 'string') return []
    const created = typeof o.created === 'number' && Number.isFinite(o.created) && o.created > 0 && o.created < 8.64e15 ? o.created : 0
    return [{ id: o.id, label: oneLineText(o.label, 80), created, replaced: o.replaced === true, ...(o.gone === true ? { gone: true } : {}), ...(typeof o.publicKey === 'string' ? { publicKey: o.publicKey } : typeof o.check === 'string' && o.check.length <= 64 ? { check: o.check } : {}) }]
  })
}

function stoppedOf(raw: unknown): { stopped?: RemoteStop } {
  if (!raw || typeof raw !== 'object') return {}
  const o = raw as { by?: unknown; at?: unknown }
  return { stopped: { by: o.by === 'quit' ? 'quit' : 'stop', at: typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : null } }
}

function startingOf(raw: unknown): { starting?: StoreWork } {
  const work = storeWorkOf(raw)
  return work ? { starting: work } : {}
}

function computerMarkOf(limited: unknown): { mark?: string } {
  return typeof limited === 'string' && limited ? { mark: createHash('sha256').update(limited).digest('hex') } : {}
}

export function thisHubName(): string {
  return hubNameForRemote(hostname()) ?? 'another computer'
}

export function hubNameForRemote(name: string): string | null {
  const clean = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return clean || null
}

function parseInstall(raw: unknown): RemoteInstall | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const pointer = (v: unknown) => {
    const p = v as { version?: unknown; node?: unknown; source?: unknown } | null
    if (!p || typeof p.version !== 'string' || typeof p.node !== 'string') return null
    const s = p.source as { kind?: unknown; commit?: unknown; dirty?: unknown } | null | undefined
    const source = s && s.kind === 'dev' && typeof s.commit === 'string' && /^[0-9a-f]{7,64}$/.test(s.commit) ? { kind: 'dev' as const, commit: s.commit, dirty: s.dirty === true } : null
    return { version: p.version, node: p.node, ...(source ? { source } : {}) }
  }
  const ls = o.lastSwitch as { id?: unknown; ended?: unknown; seen?: unknown } | null | undefined
  const lastSwitch = ls === null ? { lastSwitch: null } : ls && typeof ls.id === 'string' ? { lastSwitch: { id: ls.id, ended: ls.ended === true, seen: ls.seen === true } } : {}
  return { managed: o.managed === true, current: pointer(o.current), previous: pointer(o.previous), node: typeof o.node === 'string' ? o.node : null, ...lastSwitch }
}

export function parseAutostart(raw: unknown): RemoteAutostart | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.on !== 'boolean') return null
  const how = o.how === 'systemd' || o.how === 'task' ? o.how : null
  return { on: o.on && how !== null, how, linger: typeof o.linger === 'boolean' ? o.linger : null }
}

export type DetachAnswer =
  | { ok: true; line: ConnectionLine; how: string | null }
  | { ok: false; reason: string; message: string; node?: string; by?: string; startedAt?: number; work?: StoreWork }

export class StartedNotServing extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StartedNotServing'
  }
}

export class SwitchUnderWay extends Error {
  constructor(
    message: string,
    readonly by: string,
    readonly startedAt: number,
  ) {
    super(message)
    this.name = 'SwitchUnderWay'
  }
}

export class HostWorksOnStore extends Error {
  constructor(
    message: string,
    readonly work: StoreWork | null,
  ) {
    super(message)
    this.name = 'HostWorksOnStore'
  }
}

export function parseDetachLine(stdout: string): DetachAnswer {
  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = tryParseJson(lines[i]!)
    if (raw === undefined) continue
    const d = asObj(raw).detach
    if (!d || typeof d !== 'object') continue
    const o = asObj(d)
    if (o.ok === true) return { ok: true, line: parseConnectionLine(lines[i]!), how: typeof o.how === 'string' ? o.how : null }
    const work = o.reason === 'starting' ? storeWorkOf(o.work) : null
    return {
      ok: false,
      reason: typeof o.reason === 'string' ? o.reason : 'failed',
      message: typeof o.message === 'string' ? o.message : 'centralu serve --detach failed',
      ...(typeof o.node === 'string' ? { node: o.node } : {}),
      ...(typeof o.by === 'string' ? { by: o.by } : {}),
      ...(typeof o.startedAt === 'number' ? { startedAt: o.startedAt } : {}),
      ...(work ? { work } : {}),
    }
  }
  throw new Error('The remote did not say whether it started')
}

export class DirectTunnel implements Tunnel {
  constructor(
    private readonly line: () => ConnectionLine | Promise<ConnectionLine>,
    private readonly key: LinkKeyPair,
  ) {}
  async open(): Promise<Endpoint> {
    const line = await this.line()
    return { url: `ws://127.0.0.1:${line.port}`, auth: linkAuthOf(line, this.key, line.port), line, localPort: line.port }
  }
  onDown(): void {}
  async close(): Promise<void> {}
}

export type RemoteSpec = {
  shell: RemoteShell
  wslDistro?: string | null
  command?: string | null
  dataDir?: string | null
}

const DATA_DIR_RE = { posix: /^\/(?:[A-Za-z0-9._ -]+\/)*[A-Za-z0-9._ -]+$/, powershell: /^[A-Za-z]:(?:\\[^\\/:*?"<>|'`[\]\u2018-\u201B\p{Cc}]+)+$/u }

export function dataDirError(dir: string, shell: RemoteShell): string | null {
  const ps = shell === 'powershell'
  if (dir.length <= 240 && DATA_DIR_RE[ps ? 'powershell' : 'posix'].test(dir)) return null
  return `Not a data folder Centralu can name there: ${dir} (${ps ? "a drive path such as C:\\centralu-try, with no ' ` [ or ]" : 'an absolute path such as /tmp/centralu-try, of letters, digits, spaces and . _ -'})`
}

function dataDirSet(spec: RemoteSpec, shell: 'sh' | 'ps'): string {
  const dir = spec.dataDir
  if (!dir) return ''
  const why = dataDirError(dir, spec.shell)
  if (why) throw new Error(why)
  return shell === 'ps' ? `$env:CC_DATA_DIR = '${dir}'; ` : `CC_DATA_DIR="${dir}"; export CC_DATA_DIR; `
}

export const WSL_DISTRO_RE = /^[A-Za-z0-9._-]{1,64}$/

export function wslDistroError(name: string | null | undefined): string | null {
  return WSL_DISTRO_RE.test(name ?? '') ? null : `Not a WSL distro name: ${name || '(none)'}`
}

function distroOf(spec: RemoteSpec): string {
  const why = wslDistroError(spec.wslDistro)
  if (why) throw new Error(why)
  return spec.wslDistro!
}

export const PS_PREAMBLE =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8\nif ($env:PSModulePath -match '\\x5cPowerShell\\x5c') { $env:PSModulePath=\"$env:ProgramFiles\\WindowsPowerShell\\Modules;$PSHOME\\Modules\" }\n"

export function powershell(script: string): string {
  const full = `${PS_PREAMBLE}${script}`
  return `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(full, 'utf16le').toString('base64')}`
}

export type RemoteCommand = string | { command: string; stdin: string; expect?: readonly string[] }

export const WINDOWS_INLINE_MAX = 7_900

export const STDIN_END = '.'
export const STDIN_READY = 'CENTRALU-STDIN-READY'
export const STDIN_ACK = 'CENTRALU-STDIN-OK'
export const STDIN_READER_MS = 20_000
export const SSH_POWERSHELL_START_MS = 30_000
export const STDIN_EXIT_CUT = 3
export const STDIN_EXIT_LATE = 4
function readStdin(deadlineMs: number, startMs: number): string {
  return (
    `Write-Output '${STDIN_READY}'; $w=[Diagnostics.Stopwatch]::StartNew(); ` +
    `if (([DateTime]::Now-[Diagnostics.Process]::GetCurrentProcess().StartTime).TotalMilliseconds -gt ${startMs}) { exit ${STDIN_EXIT_LATE} }; ` +
    '$i=[Console]::OpenStandardInput(); $m=New-Object IO.MemoryStream; $b=New-Object byte[] 65536; $g=$m.GetBuffer(); $d=$false; ' +
    `while ($true) { $t=$i.ReadAsync($b,0,65536); $r=${deadlineMs}-$w.ElapsedMilliseconds; if ($r -le 0 -or -not $t.Wait([int]$r)) { exit ${STDIN_EXIT_LATE} }; $k=$t.Result; ` +
    'if ($k -le 0) { break }; $m.Write($b,0,$k); $g=$m.GetBuffer(); $n=[int]$m.Length; ' +
    'if ($n -ge 2 -and $g[$n-1] -eq 10 -and ($g[$n-2] -eq 46 -or ($n -ge 3 -and $g[$n-2] -eq 13 -and $g[$n-3] -eq 46))) { $d=$true; break } }; ' +
    `if (-not $d) { [Console]::Error.WriteLine('The input ended before its end line'); exit ${STDIN_EXIT_CUT} }; ` +
    `if ($w.ElapsedMilliseconds -gt ${deadlineMs}) { exit ${STDIN_EXIT_LATE} }; ` +
    `$s=[Text.Encoding]::ASCII.GetString($g,0,[int]$m.Length); Write-Output '${STDIN_ACK}'`
  )
}
const PS_READ_STDIN = readStdin(STDIN_READER_MS, SSH_POWERSHELL_START_MS)

const psFromStdin = (readerMs: number, startMs: number) =>
  `${readStdin(readerMs, startMs)}; $c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($s -replace '[^A-Za-z0-9+/=]',''))); & ([ScriptBlock]::Create($c))`

function framed(base64: string): string {
  return `${base64}\n${STDIN_END}\n`
}

export function powershellScript(script: string, readerMs = STDIN_READER_MS, startMs = SSH_POWERSHELL_START_MS): RemoteCommand {
  const inline = powershell(script)
  if (inline.length <= WINDOWS_INLINE_MAX) return inline
  const full = `${PS_PREAMBLE}${script}`
  return { command: powershell(psFromStdin(readerMs, startMs)), stdin: framed(Buffer.from(full, 'utf8').toString('base64')), expect: [STDIN_READY, STDIN_ACK] }
}

export function wslKeepAlive(spec: RemoteSpec | undefined): string | null {
  if (spec?.shell !== 'wsl') return null
  const distro = distroOf(spec)
  return `wsl.exe -d ${distro} --exec sleep infinity`
}

export const MANAGED_SH = 'd="${CC_DATA_DIR:-$HOME/.centralu}"; m="$d/remote/bin/centralu"'
export const MANAGED_PS =
  "$d = if ($env:CC_DATA_DIR) { $env:CC_DATA_DIR } else { Join-Path $env:USERPROFILE '.centralu' }; $m = Join-Path $d 'remote\\bin\\centralu.cmd'"

export function shimNames(spec: RemoteSpec | undefined): { npm: string; centralu: string } {
  return spec?.shell === 'powershell' ? { npm: 'npm.cmd', centralu: 'centralu.cmd' } : { npm: 'npm', centralu: 'centralu' }
}

export function npmInstall(spec: RemoteSpec | undefined): string {
  return `${shimNames(spec).npm} i -g centralu`
}

function notInstalled(where: string, spec: RemoteSpec): Error {
  return new Error(`Centralu is not installed ${where} (run \`${npmInstall(spec)}\` there, then \`${shimNames(spec).centralu} serve\` once)`)
}

export const NOT_FOUND = 'CENTRALU-NOT-FOUND'

const STALE_LAUNCHER = '; if Node was upgraded there, run `centralu serve` once from an interactive shell on that machine'

function noAnswer(err: Error, r: RemoteRun, remote: RemoteSpec): string {
  const why = lastLine(r.stderr)
  if (r.code === 127 && !remote.command?.trim()) return `The Centralu there did not run: ${why || 'exit 127'}${STALE_LAUNCHER}`
  return `${err.message}${why ? `: ${why}` : r.code ? ` (exit ${r.code})` : ''}`
}

export function connectionCommand(spec: RemoteSpec, pair: { label: string; publicKey: string } | null = null): string {
  return remoteCommand(spec, pair ? `serve --connection --pair-key ${pair.label} ${pair.publicKey} --key-paired` : 'serve --connection')
}

export function hubKeyOf(hubSelfId: string): string {
  return /^hub-([0-9a-f]{8})$/.exec(hubSelfId)?.[1] ?? createHash('sha256').update(hubSelfId).digest('hex').slice(0, 8)
}

export function pairLabel(name: string, hubKey?: string): string {
  const key = hubKey && /^[0-9a-f]{1,16}$/.test(hubKey) ? `-${hubKey}` : ''
  return `hub:${(hubNameForRemote(name) ?? 'hub').slice(0, 56)}${key}`
}

export function holderOf(label: string): string {
  return label.replace(/^hub:.+-(?=[0-9a-f]{8}$)/, 'hub:')
}

export function detachCommand(spec: RemoteSpec, from: string | null = null): string {
  const name = from === null ? null : hubNameForRemote(from)
  return remoteCommand(spec, name ? `serve --detach --from ${name}` : 'serve --detach')
}

export function stopCommand(spec: RemoteSpec, o: { forUpdate: boolean }): string {
  return remoteCommand(spec, 'serve --stop', o.forUpdate ? 'update' : 'stop')
}

export function serveCommand(spec: RemoteSpec): string {
  return remoteCommand(spec, 'serve')
}

export function autostartCommand(spec: RemoteSpec, action: 'on' | 'off' | 'remove' | 'status'): string {
  return remoteCommand(spec, `serve --autostart ${action}`)
}

export function revokeCommand(spec: RemoteSpec, id: string): string {
  if (!/^[0-9a-f]{8}$/.test(id)) throw new Error('A credential id is 8 hex characters')
  return remoteCommand(spec, `serve --revoke ${id}`)
}

export function parseRevoke(stdout: string): boolean | null {
  for (const l of stdout.split('\n').map((x) => x.trim()).reverse()) {
    const revoked = asObj(tryParseJson(l)).revoked
    if (typeof revoked === 'boolean') return revoked
  }
  return null
}

function remoteCommand(
  spec: RemoteSpec,
  args:
    | 'serve --connection'
    | 'serve --detach'
    | `serve --detach --from ${string}`
    | `serve --connection --pair-key ${string}`
    | `serve --revoke ${string}`
    | 'serve --stop'
    | 'serve'
    | 'serve --autostart on'
    | 'serve --autostart off'
    | 'serve --autostart remove'
    | 'serve --autostart status',
  hubStop: 'stop' | 'update' | null = null,
): string {
  const custom = spec.command?.trim() || null
  if (spec.shell === 'powershell') {
    if (custom) return powershell(`${custom} ${args}`)
    return powershell(
      `${dataDirSet(spec, 'ps')}${hubStop ? "$env:CENTRALU_STOP_BY = 'hub'; " : ''}${hubStop === 'update' ? "$env:CENTRALU_STOP_FOR = 'update'; " : ''}${MANAGED_PS}; if (Test-Path $m) { & $m ${args} } ` +
        `elseif (Get-Command centralu.cmd -ErrorAction SilentlyContinue) { & centralu.cmd ${args} } ` +
        "else { $l = Join-Path $d 'bin\\centralu.cmd'; " +
        `if (Test-Path $l) { & $l ${args} } else { '${NOT_FOUND}' } }`,
    )
  }
  const lookup =
    `${dataDirSet(spec, 'sh')}${hubStop ? 'CENTRALU_STOP_BY=hub; export CENTRALU_STOP_BY; ' : ''}${hubStop === 'update' ? 'CENTRALU_STOP_FOR=update; export CENTRALU_STOP_FOR; ' : ''}${MANAGED_SH}; if [ -x "$m" ]; then exec "$m" ${args}; ` +
    `elif command -v centralu >/dev/null 2>&1; then exec centralu ${args}; ` +
    `elif [ -x "$d/bin/centralu" ]; then exec "$d/bin/centralu" ${args}; ` +
    `else echo ${NOT_FOUND}; exit 127; fi`
  if (spec.shell === 'posix') return custom ? `${custom} ${args}` : `sh -c '${lookup}'`
  const distro = distroOf(spec)
  const script = custom
    ? `${custom} ${args}`
    : `PATH=$(printf %s "$PATH" | tr : '\\n' | grep -v '^/mnt/' | paste -sd: -); ${lookup}`
  const b64 = Buffer.from(script, 'utf8').toString('base64')
  return powershell(`wsl.exe -d '${distro}' -- bash -lc 'echo ${b64} | base64 -d | bash -l'`)
}

export function remoteScript(spec: RemoteSpec, script: { sh: string; ps: string }): RemoteCommand {
  if (spec.shell === 'powershell') return powershellScript(`${dataDirSet(spec, 'ps')}${script.ps}`)
  const b64 = Buffer.from(`${dataDirSet(spec, 'sh')}${script.sh}`, 'utf8').toString('base64')
  if (spec.shell === 'posix') return `printf %s ${b64} | base64 -d | sh`
  const distro = distroOf(spec)
  const inline = powershell(`wsl.exe -d '${distro}' -- bash -lc 'echo ${b64} | base64 -d | bash -l'`)
  if (inline.length <= WINDOWS_INLINE_MAX) return inline
  return { command: powershell(`${PS_READ_STDIN}; $s | wsl.exe -d '${distro}' -- bash -lc 'base64 -di | bash -l'`), stdin: framed(b64), expect: [STDIN_READY, STDIN_ACK] }
}

export type SshTunnelOptions = {
  target: string
  remote?: RemoteSpec
  configFile?: string
  ssh?: string
  env?: NodeJS.ProcessEnv
  forwardTimeoutMs?: number
  startTimeoutMs?: number
  commandTimeoutMs?: number
  detachTimeoutMs?: number
  execTimeoutMs?: number
  stdinReadyMs?: number
  stdinAckMs?: number
  hubName?: string
  hubKey?: string
  log?: (line: string) => void
}

type PairedLine = { line: ConnectionLine; key: LinkKeyPair }

export class SshTunnel implements Tunnel {
  private child: OsChild | null = null
  private readonly asking = new Set<OsChild>()
  private downListeners: ((reason: string) => void)[] = []
  private closing = false
  private readonly ended = new WeakSet<OsChild>()
  private linkBound = false
  private markless = false

  constructor(private readonly opts: SshTunnelOptions) {
    if (!opts.target.trim() || opts.target.startsWith('-')) throw new Error('Not an ssh target')
  }

  async open(marks?: MarkCheck): Promise<Endpoint> {
    this.closing = false
    await this.stopChild()
    this.ifClosed()
    const paired = await this.markedLine(marks).catch((err: unknown) => {
      this.ifClosed()
      throw err
    })
    this.ifClosed()
    const { line } = paired
    if (!line.hostRunning && !this.linkBound) {
      return { url: '', auth: null, line, localPort: 0 }
    }
    const hosting = !line.hostRunning
    let localPort = (await portFree(line.port)) ? line.port : await freePort()
    try {
      await this.forward(localPort, line.port, hosting)
    } catch (err) {
      if (localPort !== line.port) throw err
      this.ifClosed()
      localPort = await freePort()
      await this.forward(localPort, line.port, hosting)
    }
    if (this.closing) {
      await this.stopChild()
      this.ifClosed()
    }
    const served = hosting ? await this.untilServing() : paired
    return { url: `ws://127.0.0.1:${localPort}`, auth: linkAuthOf(served.line, served.key, line.port), line: served.line, localPort }
  }

  private get where(): string {
    const remote = this.opts.remote
    if (remote?.shell !== 'wsl') return `on ${this.opts.target}`
    return `in WSL (${remote.wslDistro || 'its default distro'}) on ${this.opts.target}`
  }

  async startHost(): Promise<HostStart> {
    this.ifClosed()
    const remote = this.opts.remote ?? { shell: 'posix' }
    const r = await this.run([...this.config(), '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', this.opts.target, detachCommand(remote, this.opts.hubName ?? hostname())], undefined, this.opts.detachTimeoutMs ?? SSH_DETACH_TIMEOUT_MS)
    this.ifClosed()
    if (r.code === 255) throw new Error(sshFailure(this.opts.target, r.stderr))
    if (r.stdout.includes(NOT_FOUND)) throw notInstalled(this.where, remote)
    let answer: DetachAnswer
    try {
      answer = parseDetachLine(r.stdout)
    } catch (err) {
      throw new Error(noAnswer(err as Error, r, remote))
    }
    if (answer.ok) {
      this.linkBound = false
      return { how: 'detached', note: null }
    }
    if (answer.reason === 'wmi_blocked') {
      this.linkBound = true
      return { how: 'link_bound', note: answer.message }
    }
    if (answer.reason === 'node_too_old') throw new NodeTooOld(answer.message, 'refused', answer.node ?? null)
    if (answer.reason === 'exited' && isHostCrash(answer.message)) throw new NodeTooOld(answer.message, 'crashed', null)
    if (answer.reason === 'exited' || answer.reason === 'timeout') throw new StartedNotServing(answer.message)
    if (answer.reason === 'switching') throw new SwitchUnderWay(answer.message, answer.by ?? 'another computer', answer.startedAt ?? Date.now())
    if (answer.reason === 'starting') throw new HostWorksOnStore(answer.message, answer.work ?? null)
    throw new Error(answer.message)
  }

  async exec(command: RemoteCommand): Promise<RemoteRun> {
    this.ifClosed()
    const line = typeof command === 'string' ? command : command.command
    const stdin = typeof command === 'string' ? undefined : command.stdin
    const markers: readonly string[] = typeof command === 'string' ? [] : (command.expect ?? [])
    const readyMs = this.opts.stdinReadyMs ?? SSH_STDIN_READY_MS
    const ackMs = this.opts.stdinAckMs ?? SSH_STDIN_ACK_MS
    const expect: SshExpectedLine[] = markers.map((marker, i) =>
      i === 0
        ? {
            marker,
            withinMs: readyMs,
            message: `${this.opts.target} did not start this step's PowerShell within ${durationText(readyMs)} (ssh connecting, login and PowerShell starting)`,
          }
        : {
            marker,
            withinMs: ackMs,
            message: `PowerShell on ${this.opts.target} did not confirm within ${durationText(ackMs)} that it had read this step's input, so the step did not start`,
            endedMessage: `PowerShell on ${this.opts.target} ended before it had read this step's input (its own time for that ran out, or the input was cut), so the step did not start`,
            endedCodes: [STDIN_EXIT_CUT, STDIN_EXIT_LATE],
          },
    )
    const args = [...this.config(), '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', this.opts.target, line]
    let r: SshRunResult
    try {
      r = await this.run(args, stdin, this.opts.execTimeoutMs ?? SSH_EXEC_TIMEOUT_MS, expect)
    } catch (err) {
      if (!(err instanceof SshRunFailure) || err.kind !== 'expected' || err.stage !== 1) throw err
      this.ifClosed()
      this.opts.log?.(`[ssh] ${err.message}; sending it once more`)
      try {
        r = await this.run(args, stdin, this.opts.execTimeoutMs ?? SSH_EXEC_TIMEOUT_MS, expect)
      } catch (again) {
        if (again instanceof SshRunFailure && again.kind === 'expected' && again.stage === 1) throw new Error(`${again.message}, twice. The input of a command is not reaching it`)
        throw again
      }
    }
    if (r.code === 255) throw new Error(sshFailure(this.opts.target, r.stderr))
    return markers.length ? { ...r, stdout: r.stdout.split(/\r?\n/).filter((l) => !markers.includes(l.trim())).join('\n') } : r
  }

  private async untilServing(): Promise<PairedLine> {
    const deadline = Date.now() + (this.opts.startTimeoutMs ?? 30_000)
    for (;;) {
      this.ifClosed()
      if (!this.child) throw new Error(`The ssh session that runs Centralu on ${this.opts.target} ended before it served`)
      const paired = await this.pairedLine()
      if (paired.line.hostRunning) return paired
      if (Date.now() > deadline) {
        await this.stopChild()
        throw new Error(`Centralu on ${this.opts.target} did not start serving in time`)
      }
      await sleep(500)
    }
  }

  onDown(listener: (reason: string) => void): void {
    this.downListeners.push(listener)
  }

  async close(): Promise<void> {
    this.closing = true
    for (const c of this.asking) void endChild(c)
    await this.stopChild()
  }

  private ifClosed(): void {
    if (this.closing) throw new Error(`The link to ${this.opts.target} was closed`)
  }

  private run(args: string[], stdin: string | undefined, timeoutMs: number, expect?: readonly SshExpectedLine[]): Promise<SshRunResult> {
    let child: OsChild | null = null
    return runSsh({ ssh: this.opts.ssh, args, env: this.opts.env, stdin, timeoutMs, expect, label: this.opts.target, onChild: (c) => this.asking.add((child = c)) }).finally(() => {
      if (child) this.asking.delete(child)
    })
  }

  private config(): string[] {
    return this.opts.configFile ? ['-F', this.opts.configFile] : []
  }

  get pairsAs(): string {
    return pairLabel(this.opts.hubName ?? hostname(), this.opts.hubKey)
  }

  async mark(withinMs: number): Promise<string | null> {
    return (await this.connectionLine(null, withinMs)).mark ?? null
  }

  private async markedLine(marks: MarkCheck | undefined): Promise<PairedLine> {
    if (marks && !marks.known && !this.markless) {
      const { mark } = await this.connectionLine()
      if (mark) marks.claim(mark)
      else this.markless = true
    }
    const paired = await this.pairedLine()
    if (paired.line.mark) marks?.claim(paired.line.mark)
    return paired
  }

  private async pairedLine(): Promise<PairedLine> {
    const key = newLinkKey()
    return { key, line: await this.connectionLine({ label: this.pairsAs, publicKey: key.publicKey.text }) }
  }

  private async connectionLine(pair: { label: string; publicKey: string } | null = null, timeoutMs = this.opts.commandTimeoutMs ?? SSH_COMMAND_TIMEOUT_MS): Promise<ConnectionLine> {
    const remote = this.opts.remote ?? { shell: 'posix' }
    const base = [...this.config(), '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', this.opts.target]
    const r = await this.run([...base, connectionCommand(remote, pair)], undefined, timeoutMs)
    if (pair && r.code !== 0 && r.code !== 255 && /unknown option for serve: --pair-key/.test(r.stderr + r.stdout)) return this.connectionLine(null, timeoutMs)
    if (r.code === 255) throw new Error(sshFailure(this.opts.target, r.stderr))
    if (r.stdout.includes(NOT_FOUND)) throw notInstalled(this.where, remote)
    try {
      const line = parseConnectionLine(r.stdout, remote)
      return pair && line.keyId ? { ...line, pairedAs: oneLineText(pair.label, 80) } : line
    } catch (err) {
      const why = lastLine(r.stderr)
      if (r.code !== 0 && /cannot be read by this user \((EACCES|EPERM)\)/.test(why)) throw new Error(why.replace(/^centralu serve: /, ''))
      throw new Error(noAnswer(err as Error, r, remote))
    }
  }

  private forward(localPort: number, remotePort: number, hosting = false): Promise<void> {
    this.ifClosed()
    const keepAlive = hosting ? serveCommand(this.opts.remote ?? { shell: 'posix' }) : wslKeepAlive(this.opts.remote)
    const args = [
      ...this.config(),
      ...(keepAlive ? ['-T'] : ['-N']),
      '-o', 'BatchMode=yes',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'GatewayPorts=no',
      '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      '--', this.opts.target,
      ...(keepAlive ? [keepAlive] : []),
    ]
    const child = realOs().processes.start(this.opts.ssh ?? 'ssh', args, { env: this.opts.env ?? process.env, stdio: ['ignore', 'ignore', 'pipe'], contained: false })
    this.child = child
    const kept = new Tail(FORWARD_STDERR_KEEP)
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', (d: string) => kept.push(d))
    return new Promise((resolve, reject) => {
      let settled = false
      const deadline = Date.now() + (this.opts.forwardTimeoutMs ?? 20_000)
      const fail = (message: string) => {
        if (settled) return
        settled = true
        reject(new Error(message))
      }
      child.once('error', (e) => fail(`Could not start ssh: ${e.message}`))
      child.once('exit', (code, signal) => {
        if (this.child === child) this.child = null
        if (!settled) return fail(`The ssh forward to ${this.opts.target} ended (${signal ?? code}): ${lastLine(kept.text) || 'no reason given'}`)
        if (!this.closing && !this.ended.has(child)) for (const l of this.downListeners) l(`ssh exited (${signal ?? code})${kept.text ? `: ${lastLine(kept.text)}` : ''}`)
      })
      const poll = async () => {
        while (!settled) {
          if (await accepts(localPort)) {
            settled = true
            this.opts.log?.(`[links] forward up: 127.0.0.1:${localPort} -> ${this.opts.target}:127.0.0.1:${remotePort}`)
            return resolve()
          }
          if (Date.now() > deadline) {
            this.ended.add(child)
            void endChild(child)
            return fail(`The ssh forward to ${this.opts.target} did not come up in time`)
          }
          await sleep(100)
        }
      }
      void poll()
    })
  }

  private async stopChild(): Promise<void> {
    const child = this.child
    this.child = null
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    this.ended.add(child)
    await endChild(child)
  }
}

export const SSH_COMMAND_TIMEOUT_MS = 60_000
export const SSH_DETACH_TIMEOUT_MS = 120_000
export const SSH_EXEC_TIMEOUT_MS = 30 * 60_000
export const SSH_CONNECT_ALLOWANCE_MS = 6 * 15_000
export const SSH_STDIN_READY_MS = SSH_CONNECT_ALLOWANCE_MS + SSH_POWERSHELL_START_MS
export const SSH_STDIN_ACK_MS = 30_000
const FORWARD_STDERR_KEEP = 16 * 1024

const CLIXML_MARK = /<\/?(?:Objs|Obj|S|MS|PR|TN|TNRef|Props|I32|I64|B|AV)[\s>/]|_x00[0-9A-F]{2}_/

const ESC = String.fromCharCode(27)
const ANSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}[@-_]?`, 'g')

function powershellErrorLine(line: string): string | null {
  const l = line.trim()
  if (l === '+' || l.startsWith('+ ')) return null
  if (/^\S+ \S+:\d+ \S+:\d+$/.test(l) || /^(?:At|\uc704\uce58) .+:\d+ \S+:\d+$/.test(l)) return null
  if (/^Line \|$/.test(l) || /^\d+ \|/.test(l) || /^\|\s*~*$/.test(l)) return null
  const gutter = /^\| ?(.*)$/.exec(l)
  return gutter ? gutter[1]! : line
}

function clixmlErrorText(xml: string): string {
  return [...xml.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)]
    .map((m) =>
      m[1]!
        .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]!),
    )
    .join('')
    .replace(ANSI, '')
    .split(/\r?\n/)
    .flatMap((l) => {
      const kept = powershellErrorLine(l)
      return kept === null ? [] : [kept]
    })
    .join('\n')
}

function plainPart(text: string): string {
  const mark = text.search(CLIXML_MARK)
  return mark < 0 ? text : text.slice(0, text.lastIndexOf('\n', mark) + 1)
}

function withoutClixml(s: string): string[] {
  let text = s.replace(/^#< CLIXML\r?$/gm, '')
  const parts: string[] = []
  const firstEnd = text.indexOf('</Objs>')
  const firstOpen = text.search(/<Objs[\s>]/)
  if (firstEnd >= 0 && (firstOpen < 0 || firstEnd < firstOpen)) {
    const cut = plainPart(text.slice(0, firstEnd))
    parts.push(cut, '\n', clixmlErrorText(text.slice(cut.length, firstEnd)), '\n')
    text = text.slice(firstEnd + '</Objs>'.length)
  }
  for (;;) {
    const open = text.search(/<Objs[\s>]/)
    if (open < 0) break
    parts.push(plainPart(text.slice(0, open)), '\n')
    const end = text.indexOf('</Objs>', open)
    parts.push(clixmlErrorText(end < 0 ? text.slice(open) : text.slice(open, end)), '\n')
    text = end < 0 ? '' : text.slice(end + '</Objs>'.length)
  }
  parts.push(plainPart(text))
  return parts.join('').replace(ANSI, '').split(/\r?\n/)
}

const NAMES_AN_ERROR = new RegExp(`error|denied|refused|timed out|not found|cannot|could not|${CONNECT_FAILED}`, 'i')

export function lastLine(s: string, ansi: (bytes: Buffer) => string | null = ansiText): string {
  const lines = withoutClixml(s)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('**') && !/^Node\.js v\d/.test(l) && !/^at /.test(l))
  const line = [...lines].reverse().find((l) => NAMES_AN_ERROR.test(l)) ?? lines.at(-1) ?? ''
  return unescapeBytes(line, ansi)
}

export function sshFailure(target: string, stderr: string): string {
  return `ssh could not reach ${target}: ${lastLine(stderr) || 'no answer'}`
}

export function unescapeBytes(line: string, ansi: (bytes: Buffer) => string | null = ansiText): string {
  return line.replace(/(?:\\[23][0-7]{2})+/g, (run) => {
    const bytes = Buffer.from(run.slice(1).split('\\').map((o) => parseInt(o, 8)))
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return ansi(bytes) ?? run
    }
  })
}

const CODE_PAGE_NAMES: Record<string, string> = { '932': 'shift_jis', '936': 'gbk', '949': 'euc-kr', '950': 'big5', '65001': 'utf-8' }
let ansiDecoder: TextDecoder | null | undefined

function ansiText(bytes: Buffer): string | null {
  if (ansiDecoder === undefined) {
    ansiDecoder = null
    if (process.platform !== 'win32') return null
    try {
      const out = realOs().processes.runSync(systemTool(['reg.exe']), ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { timeoutMs: 5000 }).stdout
      const page = /\bACP\s+REG_SZ\s+(\d+)/.exec(out)?.[1]
      if (page) ansiDecoder = new TextDecoder(CODE_PAGE_NAMES[page] ?? `windows-${page}`, { fatal: true })
    } catch {}
  }
  try {
    return ansiDecoder?.decode(bytes) ?? null
  } catch {
    return null
  }
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port })
    s.once('connect', () => {
      s.destroy()
      resolve(true)
    })
    s.once('error', () => resolve(false))
  })
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })
}
