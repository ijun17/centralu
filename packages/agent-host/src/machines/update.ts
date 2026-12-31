import { randomUUID } from 'node:crypto'
import { isLocalBuildVersion } from '@cc/protocol'
import { removeAutostart } from './autostart.js'
import { DATA_PS, DATA_SH, STEP, installRemote, readStep, type InstallOptions, type InstallResult, type InstalledVersion } from './install.js'
import { VERSION_WORD } from '../links/registry.js'
import { lastLine, thisHubName, NOT_FOUND, remoteScript, stopCommand, type RemoteCommand, type RemoteRun, type RemoteSpec } from '../links/tunnel.js'
import { tryParseJson } from '../kernel/json-value.js'
import { timeOfDay, sleep } from '../timing.js'

export type UpdateStep =
  | 'preflight'
  | 'registry'
  | 'node'
  | 'centralu'
  | 'build'
  | 'wait_idle'
  | 'wait_unread'
  | 'wait_open'
  | 'stop'
  | 'backup'
  | 'switch'
  | 'start'
  | 'check'
  | 'restore_store'
  | 'prune'
  | 'roll_back'
  | 'autostart'
  | 'remove'

export type HostControl = {
  exec: (command: RemoteCommand) => Promise<RemoteRun>
  spec: RemoteSpec
  target: string
  script: string
  beforeStop?: () => Promise<string | null>
  hold: () => void | Promise<void>
  step: (step: UpdateStep, count?: number) => void
  machine?: string
  by?: string
  pollMs?: number
  followMs?: number
}

export function parseStopLine(stdout: string): { ok: boolean; wasRunning: boolean; message: string | null } | null {
  for (const line of stdout.split(/\r?\n/).reverse()) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    const o = tryParseJson(t) as { v?: unknown; stop?: { ok?: unknown; wasRunning?: unknown; message?: unknown } } | null | undefined
    if (o?.v === 1 && o.stop && typeof o.stop.ok === 'boolean') {
      return { ok: o.stop.ok, wasRunning: o.stop.wasRunning === true, message: typeof o.stop.message === 'string' ? o.stop.message : null }
    }
  }
  return null
}

export async function stopRemoteHost(c: Pick<HostControl, 'exec' | 'spec' | 'target'>, o: { forUpdate: boolean }): Promise<{ wasRunning: boolean }> {
  const r = await c.exec(stopCommand(c.spec, o))
  if (r.stdout.includes(NOT_FOUND)) return { wasRunning: false }
  const answer = parseStopLine(r.stdout)
  if (!answer) {
    const why = lastLine(r.stderr)
    throw new Error(`Stopping Centralu on ${c.target} gave no answer${why ? `: ${why}` : r.code ? ` (exit ${r.code})` : ''}`)
  }
  if (!answer.ok) throw new Error(`Centralu on ${c.target} could not be stopped: ${answer.message ?? 'no reason given'}`)
  return { wasRunning: answer.wasRunning }
}

export type SwitchParams = {
  id: string
  by: string
  to: InstalledVersion
  keep: InstalledVersion | null
  was: { current: InstalledVersion | null; previous: InstalledVersion | null }
  saveStore: boolean
}

export type SwitchState = {
  id: string
  by: string
  to: InstalledVersion
  keep: InstalledVersion | null
  was: { current: InstalledVersion | null; previous: InstalledVersion | null }
  saveStore?: boolean
  step: string
  startedAt: number
  wasRunning?: boolean
  outcome?: 'done' | 'put_back' | 'failed'
  stage?: 'stop' | 'backup' | 'put_back' | 'interrupted' | 'kept'
  kept?: string
  why?: string
  putBackWhy?: string
  stopFailed?: string | null
  log?: string
  restored?: boolean
  interrupted?: boolean
  removed?: string[]
  left?: string[]
  seen?: boolean
}

function switchCommand(spec: RemoteSpec, runners: InstalledVersion[], params: SwitchParams): RemoteCommand {
  const raw = Buffer.from(JSON.stringify(params), 'utf8').toString('base64url')
  const tries = runners.filter((v) => VERSION_WORD.test(v.version) && VERSION_WORD.test(v.node))
  const sh = `${DATA_SH}
${tries
  .map(
    (v) =>
      `if [ -f "$r/versions/${v.version}/node_modules/centralu/bin/serve-switch.mjs" ]; then CENTRALU_MANAGED=1 CENTRALU_SWITCH_RUNNER='${v.version} ${v.node}'; export CENTRALU_MANAGED CENTRALU_SWITCH_RUNNER; exec "$r/node/v${v.node}/bin/node" "$r/versions/${v.version}/node_modules/centralu/bin/centralu.mjs" serve --switch ${raw}; fi`,
  )
  .join('\n')}
`
  const ps = `${DATA_PS}
${tries
  .map(
    (v) =>
      `$c = Join-Path $r 'versions\\${v.version}\\node_modules\\centralu\\bin'
if (Test-Path (Join-Path $c 'serve-switch.mjs')) { $env:CENTRALU_MANAGED = '1'; $env:CENTRALU_SWITCH_RUNNER = '${v.version} ${v.node}'; & (Join-Path $r 'node\\v${v.node}\\node.exe') (Join-Path $c 'centralu.mjs') serve --switch '${raw}'; return }`,
  )
  .join('\n')}
`
  return remoteScript(spec, { sh, ps })
}

export function switchStatusCommand(spec: RemoteSpec, seen: string | null = null): RemoteCommand {
  const seenArg = seen && /^[0-9A-Za-z-]{8,64}$/.test(seen) ? ` --seen ${seen}` : ''
  const none = `{"v":1,"switchStatus":null}`
  const sh = `${DATA_SH}; v= n=; read -r v n < "$r/switch.runner" 2>/dev/null
case "$v" in ""|[!0-9A-Za-z]*|*[!0-9A-Za-z.+-]*) echo '${none}'; exit 0 ;; esac
case "$n" in ""|[!0-9A-Za-z]*|*[!0-9A-Za-z.+-]*) echo '${none}'; exit 0 ;; esac
CENTRALU_MANAGED=1; export CENTRALU_MANAGED; exec "$r/node/v$n/bin/node" "$r/versions/$v/node_modules/centralu/bin/centralu.mjs" serve --switch-status${seenArg}
`
  const ps = `${DATA_PS}; $f = Join-Path $r 'switch.runner'
$w = if (Test-Path $f) { @((Get-Content -Raw $f).Trim() -split '\\s+') } else { @() }
if ($w.Count -ne 2 -or $w[0] -notmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$' -or $w[1] -notmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$') { '${none}'; return }
$env:CENTRALU_MANAGED = '1'; & (Join-Path $r "node\\v$($w[1])\\node.exe") (Join-Path $r "versions\\$($w[0])\\node_modules\\centralu\\bin\\centralu.mjs") serve --switch-status${seenArg}
`
  return remoteScript(spec, { sh, ps })
}

function lineOf(stdout: string, key: string): unknown {
  for (const l of stdout.split(/\r?\n/).reverse()) {
    const o = tryParseJson(l.trim()) as Record<string, unknown> | null | undefined
    if (o && typeof o === 'object' && o.v === 1 && key in o) return o[key]
  }
  return undefined
}

export async function readSwitchStatus(c: Pick<HostControl, 'exec' | 'spec'>, seen: string | null = null): Promise<SwitchState | null | undefined> {
  const r = await c.exec(switchStatusCommand(c.spec, seen))
  const s = lineOf(r.stdout, 'switchStatus')
  if (s === null) return null
  return s && typeof s === 'object' && typeof (s as SwitchState).id === 'string' ? (s as SwitchState) : undefined
}

const POLL_MS = 2_000
const FOLLOW_MS = 15 * 60_000
const LET_GO_MS = 10_000

const rowStep = (s: string): UpdateStep => (s === 'restart' ? 'roll_back' : (s as UpdateStep))

async function follow(c: HostControl, id: string): Promise<SwitchState> {
  const until = Date.now() + (c.followMs ?? FOLLOW_MS)
  const poll = c.pollMs ?? POLL_MS
  let shown: string | null = null
  let wait = poll
  for (;;) {
    const s = await readSwitchStatus(c).catch(() => undefined)
    if (s?.id === id) {
      wait = poll
      if (s.step !== shown) c.step(rowStep((shown = s.step)))
      if (s.outcome) return s
    } else wait = Math.min(wait * 2, 30_000)
    if (Date.now() > until) {
      const machine = c.machine ?? c.target
      throw new Error(`The update of ${machine} could not be followed to its end from this computer; how it ended is shown once ${machine} is reached again`)
    }
    await sleep(wait)
  }
}

const restoredNote = (version: string, machine: string) =>
  `The store on ${machine} was put back as it was before the dev build first opened it, since Centralu ${version} could not read it as the dev build left it; what was done on the dev build since is not in it`

export function switchResult(s: SwitchState, machine: string, stoppedTurns: string | null = null): InstallResult {
  const from = s.was.current
  const back = from ? `Centralu ${from.version}` : 'the Centralu that was there'
  const log = s.log ? ` The end of its host.log: ${s.log}` : ''
  if (s.outcome === 'done') {
    const note = [stoppedTurns, s.restored ? restoredNote(s.to.version, machine) : null].filter(Boolean).join(' ')
    return { current: s.to, previous: s.keep, removed: s.removed ?? [], left: s.left ?? [], ...(note ? { note } : {}) }
  }
  if (s.outcome === 'put_back') {
    if (s.interrupted) throw new Error(`The update of ${machine} to Centralu ${s.to.version} was interrupted; it runs ${back} again`)
    const store = s.saveStore ? ' Its store is as it was before the dev build first opened it.' : ''
    throw new Error(`Centralu ${s.to.version} did not start on ${machine} (${s.why}); ${s.wasRunning === false ? `${back} is back in place` : `it runs ${back} again`}.${store}${log}`)
  }
  switch (s.stage) {
    case 'stop':
      throw new Error(`Centralu on ${machine} could not be stopped: ${s.why ?? 'no reason given'}`)
    case 'backup':
      throw new Error(`The store on ${machine} could not be copied before the dev build first opened it (${s.why ?? 'no reason given'}); the release was started again and nothing was switched`)
    case 'kept':
      throw new Error(`The update of ${machine} to Centralu ${s.to.version} was interrupted; Centralu ${s.kept ?? 'another version'} was started there meanwhile and runs`)
    case 'interrupted':
      throw new Error(`The update of ${machine} to Centralu ${s.to.version} was interrupted before the switch; nothing was switched`)
    default: {
      const stop = s.stopFailed ? ` (after Centralu on ${machine} could not be stopped: ${s.stopFailed})` : ''
      throw new Error(`Centralu ${s.to.version} did not start on ${machine} (${s.why}), and putting back ${back} failed too: ${s.putBackWhy}${stop}.${log}`)
    }
  }
}

type SwitchAnswer = { ok?: unknown; reason?: unknown; by?: unknown; startedAt?: unknown; message?: unknown }

async function handSwitch(c: HostControl, command: RemoteCommand, ended: SwitchState | null | undefined): Promise<{ r: RemoteRun; answer: SwitchAnswer | undefined }> {
  const until = Date.now() + LET_GO_MS
  for (;;) {
    const r = await c.exec(command)
    const answer = lineOf(r.stdout, 'switch') as SwitchAnswer | undefined
    const endedHoldsLock = answer?.reason === 'busy' && !!ended && answer.startedAt === ended.startedAt
    if (!endedHoldsLock || Date.now() >= until) return { r, answer }
    await sleep(c.pollMs ?? POLL_MS)
  }
}

export async function handOver(c: HostControl, runners: InstalledVersion[], p: Omit<SwitchParams, 'id' | 'by'>): Promise<InstallResult> {
  const machine = c.machine ?? c.target
  const busy = (by: unknown, at: unknown) =>
    new Error(`An update of ${machine} started from ${typeof by === 'string' ? by : 'another computer'} at ${timeOfDay(typeof at === 'number' ? at : null)} is still running; try again when it ends`)
  const lastEnded = async () => {
    const s = await readSwitchStatus(c).catch(() => undefined)
    if (s && !s.outcome) throw busy(s.by, s.startedAt)
    return s
  }
  const planned = await lastEnded()
  const stoppedTurns = (await c.beforeStop?.()) ?? null
  const there = await lastEnded()
  if (there && planned !== undefined && there.id !== planned?.id) {
    throw new Error(`Another update of ${machine}, from ${there.by} at ${timeOfDay(there.startedAt)}, ended while this one waited; this one switched nothing. Update it again if it is still needed`)
  }
  await c.hold()
  c.step('stop')
  const params: SwitchParams = { id: randomUUID(), by: c.by ?? thisHubName(), ...p }
  const { r, answer } = await handSwitch(c, switchCommand(c.spec, runners, params), there)
  if (answer?.ok === false && answer.reason === 'busy') throw busy(answer.by, answer.startedAt)
  if (answer?.ok === false) throw new Error(`${machine} did not take the update: ${typeof answer.message === 'string' ? answer.message : 'no reason given'}`)
  if (answer === undefined) {
    const s = await readSwitchStatus(c).catch(() => undefined)
    if (s?.id !== params.id) {
      const why = lastLine(r.stderr)
      throw new Error(`Handing the update to ${machine} gave no answer${why ? `: ${why}` : r.code ? ` (exit ${r.code})` : ''}; nothing was switched`)
    }
  }
  const s = await follow(c, params.id)
  await readSwitchStatus(c, params.id).catch(() => undefined)
  return { ...switchResult(s, machine, stoppedTurns), current: p.to, previous: p.keep }
}

export function wayBack(next: InstalledVersion, was: SwitchParams['was']): InstalledVersion | null {
  return [was.current, was.previous].find((v) => v && v.version !== next.version && !isLocalBuildVersion(v.version)) ?? null
}

export type UpdateOptions = Omit<InstallOptions, 'exec' | 'spec' | 'target' | 'script' | 'onStep' | 'activate'>

export async function updateRemote(c: HostControl, o: UpdateOptions): Promise<InstallResult> {
  const placed = await installRemote({ ...o, exec: c.exec, spec: c.spec, target: c.target, script: c.script, activate: false, onStep: c.step })
  const next = placed.installed
  if (!next) throw new Error(`Installing on ${c.target} answered without saying what it placed; the Centralu there may be too old to be updated from another computer`)
  const was = { current: placed.current ?? null, previous: placed.previous ?? null }
  return handOver(c, [next, ...(was.current ? [was.current] : [])], { to: next, keep: wayBack(next, was), was, saveStore: false })
}

export function rollbackRemote(c: HostControl, there: { current: InstalledVersion; previous: InstalledVersion }): Promise<InstallResult> {
  c.step('preflight')
  return handOver(c, [there.current, there.previous], { to: there.previous, keep: null, was: { current: there.current, previous: there.previous }, saveStore: false })
}

const UNINSTALL_SH = `${DATA_SH}
if [ -d "$r" ]; then rm -rf "$r" || { echo "${STEP} fail remove $r"; exit 1; }; fi
echo "${STEP} uninstalled"
`
const UNINSTALL_PS = `$ErrorActionPreference = 'Stop'
${DATA_PS}
try {
  if (Test-Path $r) { Remove-Item -Recurse -Force $r }
  "${STEP} uninstalled"
} catch {
  "${STEP} fail remove $($_.Exception.Message -replace '\\s+', ' ')"
}
`

function uninstallCommand(spec: RemoteSpec): RemoteCommand {
  return remoteScript(spec, { sh: UNINSTALL_SH, ps: UNINSTALL_PS })
}

export async function uninstallRemote(c: HostControl): Promise<{ stopped: boolean }> {
  c.step('preflight')
  await c.beforeStop?.()
  await c.hold()
  c.step('stop')
  const { wasRunning } = await stopRemoteHost(c, { forUpdate: false })
  c.step('autostart')
  await removeAutostart(c)
  c.step('remove')
  readStep(await c.exec(uninstallCommand(c.spec)), 'uninstalled', c.target)
  return { stopped: wasRunning }
}
