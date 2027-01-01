import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { chooseDataDir } from '../src/data-dir.js'
import { boundGit } from '../src/dev-services/git-exec.js'
import { LinkedMachineRecords } from '../src/dev-services/store/linked-machines.js'
import { SettingsRecords } from '../src/dev-services/store/settings.js'
import { devUpdateRemote } from './dev-build.js'
import { installScript, type InstallResult } from '../src/machines/install.js'
import type { MachineRecord } from '../src/links/link-deps.js'
import { connectionCommand, NOT_FOUND, parseConnectionLine, SshTunnel, type ConnectionLine, type RemoteSpec, type SshTunnelOptions } from '../src/links/tunnel.js'
import type { HostControl, UpdateStep } from '../src/machines/update.js'

export type RemoteDevOptions = {
  machine: string
  ref: string
  repo: string
  allowDirty?: boolean
  dataDir?: string
  cwd?: string
  log?: (line: string) => void
  ssh?: Pick<SshTunnelOptions, 'ssh' | 'configFile' | 'env'>
}

export function hubDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return chooseDataDir(env).dir
}

export function findMachine(dataDir: string, name: string): MachineRecord {
  const file = join(dataDir, 'store.db')
  if (!existsSync(file)) throw new Error(`No Centralu store at ${file}; set CC_DATA_DIR to the hub's data folder`)
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    const rows = new LinkedMachineRecords(db, new SettingsRecords(db)).listLinkedMachines()
    const hit = rows.find((r) => r.id === name) ?? rows.find((r) => r.name === name) ?? rows.find((r) => r.sshTarget === name)
    if (!hit) {
      const known = rows.map((r) => `${r.id} (${r.name}, ${r.sshTarget})`).join(', ')
      throw new Error(`No linked machine is called ${name}${known ? `; linked: ${known}` : '; this computer links none'}`)
    }
    return hit
  } finally {
    db.close()
  }
}

export async function resolveCommit(ref: string, cwd: string): Promise<string> {
  if (!ref || ref.startsWith('-')) throw new Error(`Not a commit: ${ref || '(none)'}`)
  try {
    return (await boundGit(cwd).run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim()
  } catch {
    throw new Error(`${ref} is no commit this working copy knows; fetch it first`)
  }
}

async function lineThere(tunnel: SshTunnel, spec: RemoteSpec, target: string): Promise<ConnectionLine> {
  const r = await tunnel.exec(connectionCommand(spec))
  if (r.stdout.includes(NOT_FOUND)) throw new Error(`Centralu is not installed on ${target}`)
  return parseConnectionLine(r.stdout, spec)
}

export async function remoteDev(o: RemoteDevOptions): Promise<InstallResult & { machine: string }> {
  const log = o.log ?? (() => {})
  const record = findMachine(o.dataDir ?? hubDataDir(), o.machine)
  if (record.remote.command) throw new Error(`${record.name} runs a command of its own in place of centralu; a dev build goes through the installed one`)
  const commit = await resolveCommit(o.ref, o.cwd ?? process.cwd())
  const target = record.sshTarget
  const spec = record.remote
  const tunnel = new SshTunnel({ target, remote: spec, ...o.ssh, log })
  try {
    const line = await lineThere(tunnel, spec, target)
    const there = line.install
    if (!there?.current) throw new Error(`${record.name} runs no Centralu this computer installed; install the release there from Centralu first, so a dev build has a release to go back to`)
    log(`${record.name}: building ${commit.slice(0, 12)} from ${o.repo} there (protocol ${PROTOCOL_VERSION}), then swapping ${there.current.version} for it`)
    const c: HostControl = {
      exec: (cmd) => tunnel.exec(cmd),
      spec,
      target,
      machine: record.name,
      by: 'pnpm remote-dev',
      script: installScript(),
      hold: () => undefined,
      step: (s: UpdateStep) => log(`${record.name}: ${s}`),
    }
    const r = await devUpdateRemote(c, {
      repo: o.repo,
      commit,
      allowDirty: o.allowDirty === true,
      protocol: PROTOCOL_VERSION,
      there: { current: there.current, previous: there.previous },
    })
    return { ...r, machine: record.name }
  } finally {
    await tunnel.close()
  }
}
