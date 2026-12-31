import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { eventually } from '../../../../tooling/test-timing.js'
import { Store } from '../dev-services/store.js'
import { fakeExe } from '../fake-exe.test-helpers.js'
import { readCredentialFile } from '../lifecycle/serve-credentials.js'
import { realOs } from '../os/real.js'
import type { Links } from '../machines/machines.test-helpers.js'
import { cleanups, folder, hostKeyLine, runCleanups } from './links-world.test-helpers.js'
import { linksOf, QUICK_RETRY, RELEASE, remoteHost, withMachine } from './linked-pair.test-helpers.js'
import { SshTunnel } from './tunnel.js'

const { files, paths } = realOs()
const { join } = paths.path
const SERVE_FILES = new URL('../../../../packaging/npm/centralu/bin/serve-files.mjs', import.meta.url).href
const { rotateServeToken } = (await import(SERVE_FILES)) as { rotateServeToken(dataDir: string): void }

const SSH = String.raw`
const fs = require('node:fs'), net = require('node:net')
const args = process.argv.slice(2)
const world = JSON.parse(process.env.FAKE_WORLD)
const target = args[args.indexOf('--') + 1]
const { dataDir, port } = world.targets[target]
const L = args.indexOf('-L')
if (L !== -1) {
  const [bind, lport, rhost, rport] = args[L + 1].split(':')
  net.createServer((c) => { const r = net.connect(Number(rport), rhost); c.pipe(r); r.pipe(c); c.on('error', () => r.destroy()); r.on('error', () => c.destroy()); c.on('close', () => r.destroy()); r.on('close', () => c.destroy()) }).listen(Number(lport), bind)
} else {
  const pair = / --pair-key (\S+) (\S+) --key-paired;/.exec(args.at(-1))
  fs.appendFileSync(world.log, target + (pair ? ' pairs' : ' looks') + '\n')
  if (fs.existsSync(world.away) && fs.readFileSync(world.away, 'utf8') === target) { process.stderr.write('ssh: connect to host x port 22: Operation timed out\n'); process.exit(255) }
  import(world.serveFiles).then(({ ensureServeState, pairKeyServe }) => {
    const made = pair ? pairKeyServe(dataDir, pair[1], pair[2]) : null
    const state = ensureServeState(dataDir)
    console.log(JSON.stringify({ v: 1, port, ...(made ? { hostKey: world.hostKey, keyId: made.entry.id } : {}), limited: state.token, version: world.version, protocolVersion: world.protocolVersion, dataDir, hostRunning: true, takes: ['from', 'window', 'pair', 'pairKey'] }))
  })
}
`

let dir: string
let log: string
let away: string
let targets: Record<string, { dataDir: string; port: number }>

const asked = () => (files.existsSync(log) ? files.readFileSync(log, 'utf8').trim().split('\n') : [])
const credentials = (dataDir: string) => (JSON.parse(files.readFileSync(join(dataDir, 'serve.json'), 'utf8')) as { keys?: { id: string }[] }).keys?.map((c) => c.id)
const rows = (links: Links) => links.list().map((m) => [m.id, m.status, m.error])

async function computer(...names: string[]): Promise<string> {
  const dataDir = folder()
  const host = await remoteHost(0, new Store(), { full: () => readCredentialFile(join(dataDir, 'serve.json'), (p) => files.readFileSync(p, 'utf8')) })
  for (const name of names) targets[name] = { dataDir, port: host.port }
  return dataDir
}

function hub(store: Store): Links {
  const world = { targets, hostKey: hostKeyLine().hostKey, log, away, serveFiles: SERVE_FILES, version: RELEASE, protocolVersion: PROTOCOL_VERSION }
  const env = { ...process.env, FAKE_WORLD: JSON.stringify(world) }
  const links = linksOf(store, { ...QUICK_RETRY, tunnelFor: (r) => new SshTunnel({ target: r.sshTarget, remote: r.remote, ssh: join(dir, process.platform === 'win32' ? 'ssh.exe' : 'ssh'), env, hubName: 'desk', hubKey: '0000000a' }) }, RELEASE)
  cleanups.push(() => links.stop())
  return links
}

beforeEach(() => {
  dir = folder()
  log = join(dir, 'asked.log')
  away = join(dir, 'away')
  targets = {}
  fakeExe(dir, 'ssh', SSH)
})
afterEach(runCleanups)

const connected = (links: Links, id: string) => eventually(() => links.get(id)?.info().status === 'connected', 15_000)
const second = 'Already linked as Office PC. Remove one of the two.'

describe('one computer reached by two ssh targets (#2704)', () => {
  it('is refused as the second machine before it pairs, and the first keeps its credential', async () => {
    const dataDir = await computer('office', 'me@office')
    const store = new Store()
    const links = hub(store)
    const first = await links.add({ name: 'Office PC', sshTarget: 'office' })
    await connected(links, first.id)
    const held = credentials(dataDir)
    await expect(links.add({ name: 'Other', sshTarget: 'me@office' })).rejects.toThrow('me@office is already linked, as Office PC, so nothing more was linked.')
    await expect(links.add({ name: 'Other', sshTarget: 'office' })).rejects.toThrow('office is already linked, as Office PC, so nothing more was linked.')
    expect(credentials(dataDir)).toEqual(held)
    expect(rows(links)).toEqual([[first.id, 'connected', null]])
    expect(asked()).not.toContain('me@office pairs')
  })

  it('makes one machine when both are added at once', async () => {
    await computer('office', 'me@office')
    const links = hub(new Store())
    const added = await Promise.allSettled([links.add({ name: 'Office PC', sshTarget: 'office' }), links.add({ name: 'Other', sshTarget: 'me@office' })])
    expect(added.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(links.list()).toHaveLength(1)
  })

  it('stops one of two machines linked before: the same one after a restart, until the other is removed', async () => {
    const dataDir = await computer('office', 'me@office')
    const store = withMachine(withMachine(new Store(), { id: 'a', name: 'Office PC', sshTarget: 'office' }), { id: 'b', name: 'Office PC', sshTarget: 'me@office', addedAt: 2 })
    const links = hub(store)
    links.start()
    const stoppedOf = (l: Links) => l.list().find((m) => m.error === second)?.id
    const loser = String(await eventually(() => stoppedOf(links), 15_000))
    const winner = loser === 'a' ? 'b' : 'a'
    await connected(links, winner)
    expect(asked()).not.toContain(`${loser === 'a' ? 'office' : 'me@office'} pairs`)
    expect(credentials(dataDir)).toHaveLength(1)
    await links.stop()

    const again = hub(store)
    again.start()
    await connected(again, winner)
    expect(await eventually(() => stoppedOf(again), 15_000)).toBe(loser)
    expect(store.settings.appSetting(`links.mark.${loser}`)).toBeNull()

    await again.remove(winner)
    await connected(again, loser)
    expect(store.settings.appSetting(`links.mark.${winner}`)).toBeNull()
    expect(store.settings.appSetting(`links.mark.${loser}`)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is looked at once: a machine that knows its computer asks no more than before, and learns a new key', async () => {
    const dataDir = await computer('office')
    const store = withMachine(new Store(), { id: 'a', name: 'Office PC', sshTarget: 'office' })
    const links = hub(store)
    links.start()
    await connected(links, 'a')
    const mark = () => store.settings.appSetting('links.mark.a')
    const before = mark()
    rotateServeToken(dataDir)
    await links.stop()
    const again = hub(store)
    again.start()
    await connected(again, 'a')
    expect(asked().slice(0, 3)).toEqual(['office looks', 'office pairs', 'office pairs'])
    expect(mark()).toMatch(/^[0-9a-f]{64}$/)
    expect(mark()).not.toBe(before)
  })

  it('with a new key that the other machine learned first, does not pair again for the machine that is second now', async () => {
    const dataDir = await computer('office', 'me@office')
    const store = withMachine(withMachine(new Store(), { id: 'a', name: 'Old row', sshTarget: 'office', mark: 'of the key before' }), { id: 'b', name: 'Office PC', sshTarget: 'me@office', addedAt: 2 })
    files.writeFileSync(away, 'office')
    const links = hub(store)
    links.start()
    await connected(links, 'b')
    files.rmSync(away)
    links.reconnect('a')
    await eventually(() => links.get('a')?.info().error === second, 15_000)
    await links.stop()
    const held = credentials(dataDir)
    files.rmSync(log)
    const again = hub(store)
    again.start()
    await connected(again, 'b')
    await eventually(() => again.get('a')?.info().error === second, 15_000)
    expect(asked()).not.toContain('office pairs')
    expect(held).toHaveLength(1)
  })

  it('that did not answer while it was added is looked at before its first pairing', async () => {
    const dataDir = await computer('office', 'me@office')
    const links = hub(new Store())
    const first = await links.add({ name: 'Office PC', sshTarget: 'office' })
    await connected(links, first.id)
    const held = credentials(dataDir)
    files.writeFileSync(away, 'me@office')
    const later = await links.add({ name: 'Other', sshTarget: 'me@office' })
    files.rmSync(away)
    await eventually(() => links.get(later.id)?.info().error === second, 15_000)
    expect(asked()).not.toContain('me@office pairs')
    expect(credentials(dataDir)).toEqual(held)
  })

  it('has no mark left from a machine of the same id that an older build removed', () => {
    const store = new Store()
    store.settings.setAppSetting('links.mark.a', 'of the machine before')
    withMachine(store, { id: 'a' })
    expect(store.settings.appSetting('links.mark.a')).toBeNull()
  })

  it('is two computers to a hub where it keeps two data folders, as Windows and its WSL do', async () => {
    await computer('office')
    await computer('office-wsl')
    const links = hub(new Store())
    const a = await links.add({ name: 'Office PC', sshTarget: 'office' })
    const b = await links.add({ name: 'Office WSL', sshTarget: 'office-wsl' })
    await connected(links, a.id)
    await connected(links, b.id)
  })
})
