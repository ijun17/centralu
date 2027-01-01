import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { credentialCheck, usedEvent, verifierOf, type ListedCredential, type CredentialsReport } from '../lifecycle/serve-credentials.js'
import { storeRegistry } from './stored.js'
import { newLinkKey, type LinkKeyPair } from '../transport/link-keys.js'
import { directTunnel, HUB_KEY, hubEntry, runCleanups, takesHubKey, TOKEN } from './links-world.test-helpers.js'
import { SLOW, eventually, quietFor } from '../../../../tooling/test-timing.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { remoteHost, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

describe('machines.revokeCredential (#1405)', () => {
  async function setup() {
    const remote = await remoteHost(0, new Store(), {})
    const runs: string[] = []
    let held = ['aaaa1111', 'bbbb2222']
    const exec = async (cmd: string) => {
      const id = /serve --revoke ([0-9a-f]{8})/.exec(cmd)?.[1]
      runs.push(id ? `revoke ${id}` : cmd)
      const revoked = id !== undefined && held.includes(id)
      held = held.filter((h) => h !== id)
      return { code: revoked ? 0 : 1, stderr: '', stdout: `${JSON.stringify({ v: 1, revoked, id })}\n` }
    }
    const others = () => ['aaaa1111', 'bbbb2222'].map((id) => ({ id, label: id === 'aaaa1111' ? 'hub:studio' : 'agent-script', created: 5, replaced: false }))
    const tunnel = Object.assign(directTunnel(() => lineFor(remote.port, { others: others() })), { exec })
    const hub = await hubHost(() => lineFor(remote.port), new Store(), true, { tunnelFor: () => tunnel })
    await eventually(() => status(hub) === 'connected')
    return { hub, u: await ui(hub.port), runs }
  }

  it("lists the machine's other full credentials on its row, from its connection line", async () => {
    const { hub } = await setup()
    expect(hub.links.list()[0]!.otherCredentials).toEqual([
      { id: 'aaaa1111', label: 'hub:studio', created: 5, replaced: false, hubsName: false },
      { id: 'bbbb2222', label: 'agent-script', created: 5, replaced: false, hubsName: false },
    ])
  })

  it('withdraws one there over ssh, and the row and the event follow', async () => {
    const { hub, u, runs } = await setup()
    const row = await u.call('machines.revokeCredential', { machineId: 'm1', credentialId: 'bbbb2222' })
    expect(row.otherCredentials).toEqual([{ id: 'aaaa1111', label: 'hub:studio', created: 5, replaced: false, hubsName: false }])
    expect(runs).toEqual(['revoke bbbb2222'])
    await eventually(() => u.events().some((e) => e.type === 'machine_status' && e.machine.otherCredentials?.length === 1))
    expect(status(hub)).toBe('connected')
  })

  it('keeps a withdrawn credential off the row even when a line read before the revoke still names it', async () => {
    const { hub, u } = await setup()
    await u.call('machines.revokeCredential', { machineId: 'm1', credentialId: 'aaaa1111' })
    await u.call('machines.disconnect', { machineId: 'm1' })
    expect(hub.links.list()[0]!.otherCredentials).toBeNull()
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual(['bbbb2222'])
  })

  it("withdraws over the machine's own ssh without opening its link, and says when there was none to withdraw", async () => {
    const { hub, u, runs } = await setup()
    await u.call('machines.disconnect', { machineId: 'm1' })
    await u.call('machines.revokeCredential', { machineId: 'm1', credentialId: 'bbbb2222' })
    expect(status(hub)).toBe('disconnected')
    await u.call('machines.revokeCredential', { machineId: 'm1', credentialId: 'bbbb2222' })
    expect(runs).toEqual(['revoke bbbb2222', 'revoke bbbb2222'])
  })

  async function serveMachine(start: ListedCredential[], o: { without?: string[] } = {}) {
    let listed = start
    const remote = await remoteHost(0, new Store(), { credentials: () => listed, ...(o.without ? { without: o.without } : {}) })
    const line = () => lineFor(remote.port, { pairedAs: 'hub:hub-mac-0123abcd', others: [] })
    const hub = await hubHost(line, new Store(), true, { credentialsMs: 20 })
    await eventually(() => status(hub) === 'connected')
    return { hub, set: (next: ListedCredential[]) => (listed = next) }
  }
  const cred = (id: string, label: string, replaced = false): ListedCredential => ({ id, label, created: 7, replaced })
  const own: ListedCredential = { ...cred('cccc3333', 'hub:hub-mac-0123abcd', true), publicKey: HUB_KEY.publicKey.text }

  it('remembers what the person withdrew from the row across a restart of the hub, so a record the host keeps does not bring it back (#1712)', async () => {
    const remote = await remoteHost(0, new Store(), { credentials: () => [own, { ...cred('aaaa1111', 'agent-script'), gone: true }] })
    const store = new Store()
    const exec = async () => ({ code: 0, stderr: '', stdout: `${JSON.stringify({ v: 1, revoked: true, id: 'aaaa1111' })}
` })
    const line = () => lineFor(remote.port, { pairedAs: 'hub:hub-mac-0123abcd', others: [] })
    const tunnelFor = () => Object.assign(directTunnel(line), { exec })
    const first = await hubHost(line, store, true, { tunnelFor, credentialsMs: 60_000 })
    await eventually(() => first.links.list()[0]!.otherCredentials?.some((c) => c.id === 'aaaa1111') === true)
    await (await ui(first.port)).call('machines.revokeCredential', { machineId: 'm1', credentialId: 'aaaa1111' })
    expect(first.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual([])
    await first.links.stop()
    const second = await hubHost(line, store, false, { tunnelFor, credentialsMs: 60_000 })
    await eventually(() => second.links.list()[0]!.otherCredentials !== null)
    expect(second.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual([])
  })

  it('keeps what the person withdrew until the machine’s host holds no record of it, however long no hub read it, and forgets it then (#1712)', async () => {
    let record: string[] = ['aaaa1111']
    const remote = await remoteHost(0, new Store(), {
      credentials: () => ({ credentials: [own, ...record.map((id) => ({ ...cred(id, 'agent-script'), gone: true }))], usedIds: record }),
    })
    const store = new Store()
    store.settings.setAppSetting('links.revoked.m1', JSON.stringify({ aaaa1111: Date.now() - 20 * 24 * 60 * 60 * 1000 }))
    const line = () => lineFor(remote.port, { pairedAs: 'hub:hub-mac-0123abcd', others: [] })
    const hub = await hubHost(line, store, true, { credentialsMs: 20 })
    await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
    await new Promise((r) => setTimeout(r, 120))
    expect(hub.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual([])
    expect(store.settings.appSetting('links.revoked.m1')).toContain('aaaa1111')
    record = []
    await eventually(() => store.settings.appSetting('links.revoked.m1') === null)
    expect(hub.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual([])
  })

  it('keeps a withdrawal for a host that does not say its ids, 20 days on', async () => {
    const remote = await remoteHost(0, new Store(), { credentials: () => ({ credentials: [own, { ...cred('aaaa1111', 'agent-script'), gone: true }] }) })
    const store = new Store()
    store.settings.setAppSetting('links.revoked.m1', JSON.stringify({ aaaa1111: Date.now() - 20 * DAY_MS }))
    const line = () => lineFor(remote.port, { pairedAs: 'hub:hub-mac-0123abcd', others: [] })
    const hub = await hubHost(line, store, true, { credentialsMs: 20 })
    await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
    await new Promise((r) => setTimeout(r, 120))
    expect(hub.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual([])
    expect(store.settings.appSetting('links.revoked.m1')).toContain('aaaa1111')
  })

  it('lists a credential again at the next withdrawal once its own is 60 days old and the machine still holds it (#2705)', async () => {
    const remote = await remoteHost(0, new Store(), { credentials: () => [own, cred('aaaa1111', 'agent-script'), cred('bbbb2222', 'other')] })
    const store = new Store()
    store.settings.setAppSetting('links.revoked.m1', JSON.stringify({ aaaa1111: Date.now() - 20 * DAY_MS }))
    const exec = async () => ({ code: 0, stderr: '', stdout: `${JSON.stringify({ v: 1, revoked: true, id: 'bbbb2222' })}\n` })
    const line = () => lineFor(remote.port, { pairedAs: 'hub:hub-mac-0123abcd', others: [] })
    const hub = await hubHost(line, store, true, { tunnelFor: () => Object.assign(directTunnel(line), { exec }), credentialsMs: 60_000 })
    const ids = () => hub.links.list()[0]!.otherCredentials?.map((c) => c.id)
    await eventually(() => ids()?.length === 1)
    expect(ids()).toEqual(['bbbb2222'])
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 41 * DAY_MS })
    try {
      await (await ui(hub.port)).call('machines.revokeCredential', { machineId: 'm1', credentialId: 'bbbb2222' })
      expect(ids()).toEqual(['aaaa1111'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the withdrawals per machine in the registry, forgets them with the machine, and ignores what is not a withdrawal', () => {
    const store = new Store()
    const registry = storeRegistry(store)
    registry.add({ id: 'm1', name: 'Box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1 })
    expect(registry.list()[0]!.revoked).toBeUndefined()
    registry.setRevoked?.('m1', { aaaa1111: 5, bbbb2222: 6 })
    expect(registry.list()[0]!.revoked).toEqual({ aaaa1111: 5, bbbb2222: 6 })
    registry.setRevoked?.('m1', Object.fromEntries(Array.from({ length: 300 }, (_, i) => [i.toString(16).padStart(8, '0'), i + 1])))
    expect(Object.keys(registry.list()[0]!.revoked ?? {})).toHaveLength(256)
    expect(registry.list()[0]!.revoked?.['0000012b']).toBe(300)
    store.settings.setAppSetting('links.revoked.m1', '{"aaaa1111":"yesterday","bbbb2222":9}')
    expect(registry.list()[0]!.revoked).toEqual({ bbbb2222: 9 })
    store.settings.setAppSetting('links.revoked.m1', 'not json')
    expect(registry.list()[0]!.revoked).toBeUndefined()
    registry.setRevoked?.('m1', { cccc3333: 1 })
    registry.remove('m1')
    expect(store.settings.appSetting('links.revoked.m1')).toBeNull()
  })

  it('shows a pairing made there while the link is up, without waiting for the next link', async () => {
    const { hub, set } = await serveMachine([own])
    await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([])
    set([own, cred('dddd4444', 'window')])
    await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'dddd4444', label: 'window', created: 7, replaced: false, hubsName: false }])
    set([own, cred('eeee5555', 'window', true)])
    await eventually(() => hub.links.list()[0]!.otherCredentials?.[0]?.id === 'eeee5555')
    expect(hub.links.list()[0]!.otherCredentials?.[0]).toMatchObject({ label: 'window', replaced: true })
    expect(status(hub)).toBe('connected')
  })

  it("marks a credential under this hub's own name that it did not make, and says when its own is gone", async () => {
    const { hub, set } = await serveMachine([own])
    await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
    expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
    set([cred('ffff6666', 'hub:hub-mac-0123abcd', true)])
    await eventually(() => hub.links.list()[0]!.ownCredentialGone)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'ffff6666', label: 'hub:hub-mac-0123abcd', created: 7, replaced: true, hubsName: true }])
  })

  it("says this hub's own credential was taken while its link held it, and keeps saying it once the link pairs again (#1405 review)", async () => {
    const label = 'hub:hub-mac-0123abcd'
    let keys = [hubEntry()]
    const remote = await remoteHost(0, new Store(), { full: () => takesHubKey(TOKEN, keys), credentials: () => keys.map((k) => ({ ...cred(k.id, k.label), publicKey: k.publicKey })) })
    let links = 0
    const line = () => lineFor(remote.port, { keyId: links++ ? 'dddd4444' : 'cccc3333', pairedAs: label, others: [] })
    const hub = await hubHost(line, new Store(), true, { credentialsMs: 20 })
    await eventually(() => status(hub) === 'connected' && hub.links.list()[0]!.otherCredentials !== null)
    expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
    keys = [hubEntry(HUB_KEY, 'dddd4444')]
    await eventually(() => links >= 2 && status(hub) === 'connected')
    await eventually(() => hub.links.list()[0]!.ownCredentialGone)
    await new Promise((r) => setTimeout(r, 100))
    expect(status(hub)).toBe('connected')
    expect(hub.links.list()[0]!.ownCredentialGone).toBe(true)
  })

  it('lists none of the keys this hub linked with before, though a host up to 0.1.0-beta.137 marks each new one as replacing the last', async () => {
    const [first, second] = [HUB_KEY, newLinkKey()]
    let now = hubEntry(first)
    const used: ListedCredential[] = []
    const remote = await remoteHost(0, new Store(), {
      full: () => takesHubKey(TOKEN, [now]),
      credentials: () => ({ credentials: [...used, { id: now.id, label: now.label, created: 8, replaced: true, publicKey: now.publicKey }, cred('dddd4444', 'window')], usedUnderHubLabels: used.map(({ replaced: _replaced, gone: _gone, ...u }) => u) }),
    })
    const line = () => lineFor(remote.port, { keyId: now.id, pairedAs: now.label, others: [] })
    const [one, two] = [directTunnel(line, first), directTunnel(line, second)]
    let opens = 0
    const tunnel = directTunnel(line)
    tunnel.open = () => (opens++ ? two : one).open()
    const hub = await hubHost(line, new Store(), true, { credentialsMs: 20, tunnelFor: () => tunnel })
    await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
    used.push({ id: now.id, label: now.label, created: 7, replaced: true, gone: true, publicKey: now.publicKey })
    now = hubEntry(second, 'eeee5555')
    await eventually(() => opens === 2 && status(hub) === 'connected' && hub.links.list()[0]!.otherCredentials !== null)
    await quietFor(100)
    expect(hub.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual(['dddd4444'])
  })

  describe('what a window is told once a link is up again (#3535)', () => {
    const label = hubEntry().label
    const studio = { ...cred('aaaa1111', 'hub:studio-89abcdef'), created: 5 }

    async function toldOnceUpAgain(
      report: (own: ListedCredential, opens: number, nonce: string) => Partial<CredentialsReport>,
      others: ListedCredential[] = [studio],
      cut?: (remote: Awaited<ReturnType<typeof remoteHost>>) => void,
    ) {
      let [now, opens, reads] = [hubEntry(), 0, 0]
      const remote = await remoteHost(0, new Store(), {
        full: () => takesHubKey(TOKEN, [now]),
        credentials: (nonce) => {
          reads++
          return report({ ...cred(now.id, label), publicKey: now.publicKey }, opens, nonce!)
        },
      })
      const line = () => lineFor(remote.port, { keyId: now.id, pairedAs: label, others })
      const tunnel = directTunnel(line)
      tunnel.open = () => {
        const key = newLinkKey()
        now = hubEntry(key, `cccc000${++opens}`)
        return directTunnel(line, key).open()
      }
      const hub = await hubHost(line, new Store(), true, { credentialsMs: 20, tunnelFor: () => tunnel })
      await eventually(() => status(hub) === 'connected' && reads >= 3)
      const u = await ui(hub.port)
      await u.call('machines.list')
      const rows = () => u.events().flatMap((e) => (e.type === 'machine_status' ? [e.machine] : []))
      const earlier = rows().length
      if (cut) cut(remote)
      else await u.call('machines.reconnect', { machineId: 'm1' })
      const down = () => rows().findLastIndex((m) => m.status !== 'connected')
      await eventually(() => down() >= earlier && rows().at(-1)?.status === 'connected')
      const before = reads
      await eventually(() => reads >= before + 3)
      expect(opens).toBe(cut ? 1 : 2)
      return rows().slice(down() + 1)
    }

    it('does not say this hub’s own access is gone, nor list the access of the link before, and lists a foreign one once', async () => {
      const foreign = cred('eeee5555', label)
      const told = await toldOnceUpAgain(
        (own, _opens, nonce) => {
          const checked = { ...foreign, check: credentialCheck(verifierOf('a secret of another program'), nonce) }
          return { credentials: [own, studio, checked], usedUnderHubLabels: [own, checked] }
        },
        [studio, foreign],
      )
      for (const m of told) expect(m).toMatchObject({ ownCredentialGone: false, otherCredentials: [{ id: 'aaaa1111' }, { id: 'eeee5555' }] })
    })

    it('does not say the credential file cannot be read, when it can by now', async () => {
      const told = await toldOnceUpAgain((own, opens) => (opens === 1 ? { credentials: null, unreadable: 'EACCES' } : { credentials: [own, studio] }))
      for (const m of told) expect(m.credentialFileUnreadable).toBe(false)
    })

    it('ends on what the machine’s host holds, when the same line was dialed again', async () => {
      let there = [studio, cred('bbbb2222', 'agent-script')]
      const told = await toldOnceUpAgain((own) => ({ credentials: [own, ...there] }), [studio], (remote) => {
        there = [studio]
        for (const ws of (remote.server as unknown as { clients: Set<{ terminate(): void }> }).clients) ws.terminate()
      })
      expect(told.at(-1)).toMatchObject({ ownCredentialGone: false, otherCredentials: [{ id: 'aaaa1111' }] })
      expect(told.at(-1)!.otherCredentials).toHaveLength(1)
    })
  })

  it("reads this hub's own credential listed as gone as gone, and counts no gone one among the more (self-check)", async () => {
    const { hub, set } = await serveMachine([own])
    await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
    const many = Array.from({ length: 34 }, (_, i) => cred(i.toString(16).padStart(8, '0'), `junk-${i}`))
    set([{ ...own, gone: true }, ...many, { ...cred('abab1212', 'x'), gone: true }])
    await eventually(() => hub.links.list()[0]!.ownCredentialGone)
    expect(hub.links.list()[0]!.otherCredentialsMore).toBe(2)
  })

  it("lists one used under this hub's own label that this hub did not pair, as gone, and none of its own", async () => {
    const label = 'hub:hub-mac-0123abcd'
    const used = [
      { id: '0000aaaa', label, created: 1 },
      { id: 'cccc3333', label, created: 2, publicKey: HUB_KEY.publicKey.text },
      { id: 'abab1212', label, created: 3 },
      { id: 'efef3434', label: 'hub:studio-89abcdef', created: 4 },
    ]
    const remote = await remoteHost(0, new Store(), { credentials: () => ({ credentials: [own], usedUnderHubLabels: used }) })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => (hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
    const row = hub.links.list()[0]!
    expect(row.otherCredentials).toEqual([{ id: 'abab1212', label, created: 3, replaced: false, gone: true, hubsName: true }])
    expect(row.ownCredentialGone).toBe(false)
  })

  it('takes one used under an earlier name of this computer before its own for its own, and lists one used after it and one that stands (#3535)', async () => {
    const [mine, before] = ['hub:hub-mac-0123abcd', 'hub:hub-mac.lan-0123abcd']
    const past = { id: '0000aaaa', label: before, created: 1 }
    const later = { id: 'abab1212', label: before, created: 3 }
    const stands = { ...cred('cdcd5656', before), publicKey: newLinkKey().publicKey.text }
    const elsewhere = { id: 'efef3434', label: 'hub:hub-mac.lan-89abcdef', created: 4 }
    const gone = (c: typeof past) => ({ ...c, replaced: false, gone: true })
    const remote = await remoteHost(0, new Store(), {
      credentials: () => ({ credentials: [own, stands, gone(past), gone(later), gone(elsewhere)], usedUnderHubLabels: [past, { id: own.id, label: mine, created: 2, publicKey: own.publicKey! }, later, stands, elsewhere] }),
    })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: mine, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => (hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([cred(stands.id, before), gone(elsewhere), gone(later)].map((c) => ({ ...c, hubsName: false })))
  })

  it("lists one that reuses this hub's credential id with another secret, as gone, and the hub's own is still not listed", async () => {
    const label = 'hub:hub-mac-0123abcd'
    const other = verifierOf('another secret of that user')
    const remote = await remoteHost(0, new Store(), {
      credentials: (nonce) =>
        ({
          credentials: [own],
          usedUnderHubLabels: [
            { id: 'cccc3333', label, created: 2, publicKey: HUB_KEY.publicKey.text },
            { id: 'cccc3333', label, created: 3, check: credentialCheck(other, nonce!) },
          ],
        }),
    })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => (hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
    const row = hub.links.list()[0]!
    expect(row.otherCredentials).toEqual([{ id: 'cccc3333', label, created: 3, replaced: false, gone: true, hubsName: true }])
    expect(JSON.stringify(row)).not.toContain('"check"')
    expect(row.ownCredentialGone).toBe(false)
  })

  it("lists a live entry that reuses this hub's credential id with another secret, and says its own is gone when only that is left", async () => {
    const label = 'hub:hub-mac-0123abcd'
    const other = verifierOf('another secret of that user')
    let ownStays = true
    const remote = await remoteHost(0, new Store(), {
      credentials: (nonce) =>
        ({
          credentials: [...(ownStays ? [own] : []), { ...cred('cccc3333', label, true), check: credentialCheck(other, nonce!) }],
        }),
    })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => (hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'cccc3333', label, created: 7, replaced: true, hubsName: true }])
    expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
    ownStays = false
    await eventually(() => hub.links.list()[0]!.ownCredentialGone)
  })

  describe('a hub’s key entry that has this hub’s credential id (#1717 recheck, F1)', () => {
    const label = 'hub:hub-mac-0123abcd'
    const publicKey = 'K'.repeat(43)

    it('is listed, live or used and gone, beside the hub’s own, which is still not listed', async () => {
      let gone = false
      const remote = await remoteHost(0, new Store(), {
        credentials: () => ({ credentials: [own, { id: 'cccc3333', label, created: 9, replaced: false, publicKey, ...(gone ? { gone: true } : {}) }] }),
      })
      const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 20 })
      await expect.poll(() => hub.links.list()[0]!.otherCredentials, { timeout: 3000 * SLOW }).toEqual([{ id: 'cccc3333', label, created: 9, replaced: false, hubsName: true }])
      expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
      gone = true
      await expect.poll(() => hub.links.list()[0]!.otherCredentials, { timeout: 3000 * SLOW }).toEqual([{ id: 'cccc3333', label, created: 9, replaced: false, gone: true, hubsName: true }])
      expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
    })

    it('is listed as used and gone when only the host’s record of its use names it, under the hub’s label', async () => {
      const remote = await remoteHost(0, new Store(), {
        credentials: () => ({
          credentials: [own],
          usedUnderHubLabels: [
            { id: 'cccc3333', label, created: 2, publicKey: HUB_KEY.publicKey.text },
            { id: 'cccc3333', label, created: 3, publicKey },
          ],
        }),
      })
      const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 20 })
      await expect.poll(() => hub.links.list()[0]!.otherCredentials, { timeout: 3000 * SLOW }).toEqual([{ id: 'cccc3333', label, created: 3, replaced: false, gone: true, hubsName: true }])
      expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
    })
  })

  it("keeps taking its own credential for its own across a read that cannot be read there, though the list was checked under an earlier nonce", async () => {
    let unreadable = false
    const remote = await remoteHost(0, new Store(), {
      credentials: () =>
        unreadable
          ? { credentials: null, unreadable: 'EACCES' }
          : { credentials: [own, cred('dddd4444', 'window')] },
    })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: own.label, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
    unreadable = true
    await eventually(() => hub.links.list()[0]!.credentialFileUnreadable)
    expect(hub.links.list()[0]).toMatchObject({ ownCredentialGone: false, otherCredentials: [expect.objectContaining({ id: 'dddd4444' })] })
    expect(hub.links.list()[0]!.otherCredentials).toHaveLength(1)
  })

  it('lists a foreign access under this hub’s own label once, while the machine’s credential file cannot be read (#3535)', async () => {
    let unreadable = false
    const foreign = cred('eeee5555', own.label)
    const remote = await remoteHost(0, new Store(), {
      credentials: (nonce) => {
        const checked = { ...foreign, check: credentialCheck(verifierOf('a secret of another program'), nonce!) }
        return { ...(unreadable ? { credentials: null, unreadable: 'EACCES' } : { credentials: [own, checked] }), usedUnderHubLabels: [own, checked] }
      },
    })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: own.label, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
    unreadable = true
    await eventually(() => hub.links.list()[0]!.credentialFileUnreadable)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([{ ...foreign, hubsName: true }])
  })

  it("says the machine's credential file cannot be read, keeps the last list, and does not take its own for gone", async () => {
    let report: Partial<CredentialsReport> = { credentials: [own, cred('dddd4444', 'window')] }
    const remote = await remoteHost(0, new Store(), { credentials: () => report })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: own.label, others: [] }), new Store(), true, { credentialsMs: 20 })
    await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
    expect(hub.links.list()[0]!.credentialFileUnreadable).toBe(false)
    report = { credentials: null, unreadable: 'EACCES' }
    await eventually(() => hub.links.list()[0]!.credentialFileUnreadable)
    expect(hub.links.list()[0]).toMatchObject({ ownCredentialGone: false, otherCredentials: [expect.objectContaining({ id: 'dddd4444' })] })
    report = { credentials: [own] }
    await eventually(() => !hub.links.list()[0]!.credentialFileUnreadable)
    report = { credentials: null, unreadable: 'EACCES' }
    await eventually(() => hub.links.list()[0]!.credentialFileUnreadable)
    report = { credentials: null, unreadable: null }
    await eventually(() => !hub.links.list()[0]!.credentialFileUnreadable)
  })

  it('marks a machine that cannot read its credential file as that, not as its credential withdrawn, and says so when it refuses the link again (#2980)', async () => {
    const label = 'hub:hub-mac-0123abcd'
    let unreadable = false
    const remote = await remoteHost(0, new Store(), {
      full: () => (unreadable ? { full: [], open: [], unreadable: { code: 'EACCES', since: 1 } } : takesHubKey()),
      credentials: () => (unreadable ? { credentials: null, unreadable: 'EACCES' } : [own]),
    })
    const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 3_600_000 })
    await eventually(() => status(hub) === 'connected')
    unreadable = true
    await eventually(() => hub.links.list()[0]!.credentialFileUnreadable)
    await eventually(() => status(hub) === 'refused')
    expect(hub.links.list()[0]!.error).toBe('Remote box cannot read its credential file')
    expect(hub.links.list()[0]!.ownCredentialGone).toBe(false)
  })

  it('lists one used, then withdrawn, as gone, with nothing to revoke', async () => {
    const { hub, set } = await serveMachine([own])
    set([own, { ...cred('abab1212', 'x'), gone: true }])
    await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
    expect(hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'abab1212', label: 'x', created: 7, replaced: false, gone: true, hubsName: false }])
  })

  it('lists the first 32 and counts the rest, so a flood of entries cannot hide the one after them', async () => {
    const many = Array.from({ length: 40 }, (_, i) => cred(i.toString(16).padStart(8, '0'), `junk-${i}`))
    const { hub } = await serveMachine([own, ...many])
    await eventually(() => (hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
    const row = hub.links.list()[0]!
    expect(row.otherCredentials).toHaveLength(32)
    expect(row.otherCredentialsMore).toBe(8)
  })

  it('counts every entry past the first 32, however many, so the count is exact (#1405 review)', async () => {
    const many = Array.from({ length: 1205 }, (_, i) => cred(i.toString(16).padStart(8, '0'), `junk-${i}`))
    const { hub } = await serveMachine([own, ...many])
    await eventually(() => (hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
    const row = hub.links.list()[0]!
    expect(row.otherCredentials).toHaveLength(32)
    expect(row.otherCredentialsMore).toBe(1205 - 32)
  })

  it("refuses to withdraw this computer's own credential, which the next link would make again, and asks nothing", async () => {
    const { u, runs } = await setup()
    await expect(u.call('machines.revokeCredential', { machineId: 'm1', credentialId: 'cccc3333' })).rejects.toThrow(/this computer's own credential/)
    expect(runs).toEqual([])
  })

  describe('a full hello the machine’s host tells the hub of as it is let in (#1712)', () => {
    const label = 'hub:hub-mac-0123abcd'
    const told = (id: string, secret: string, o: { label?: string; nonce?: string } = {}) => usedEvent({ id, verifier: verifierOf(secret), label: o.label ?? 'agent-script', created: 9, replaced: false }, o.nonce ?? 'bm9uY2Vub25jZQ')

    async function machine(listed: (nonce?: string) => ListedCredential[] | Partial<CredentialsReport>) {
      let reads = 0
      const remote = await remoteHost(0, new Store(), {
        credentials: (nonce) => listed(nonce),
        onCall: (m) => {
          if (m === 'host.credentials') reads++
        },
      })
      const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 60_000 })
      await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
      return { remote, hub, reads: () => reads }
    }

    it('lists a use told of, on the row, though the host stops before the hub can read it: as held, since no read has said it was withdrawn', async () => {
      let stopped = false
      const m = await machine(() => {
        if (stopped) throw new Error('the host stopped')
        return [own]
      })
      expect(m.hub.links.list()[0]!.otherCredentials).toEqual([])
      stopped = true
      m.remote.server.broadcast(told('abab1212', 'a secret of that user'))
      await eventually(() => m.hub.links.list()[0]!.otherCredentials?.length === 1)
      expect(m.hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'abab1212', label: 'agent-script', created: 9, replaced: false, hubsName: false }])
      expect(JSON.stringify(m.hub.links.list()[0])).not.toMatch(/"check"|"nonce"/)
      await m.remote.close()
      await eventually(() => status(m.hub) !== 'connected')
      expect(m.hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'abab1212', label: 'agent-script', created: 9, replaced: false, hubsName: false }])
    })

    it('shows a use told of as held while the read fails, and as used and withdrawn once a read answered without it', async () => {
      let answers = false
      const remote = await remoteHost(0, new Store(), {
        credentials: () => {
          if (!answers) throw new Error('the read fails')
          return { credentials: [own], usedIds: [] }
        },
      })
      const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 60_000 })
      await eventually(() => status(hub) === 'connected')
      remote.server.broadcast(told('abab1212', 'a secret of that user'))
      await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
      expect(hub.links.list()[0]!.otherCredentials?.[0]).not.toHaveProperty('gone')
      answers = true
      remote.server.broadcast(told('abab1212', 'a secret of that user', { nonce: 'c2Vjb25kbm9uY2U' }))
      await eventually(() => hub.links.list()[0]!.otherCredentials?.[0]?.gone === true)
    })

    it('leaves it to the host’s own answer once a read has answered: the report is only for the time before', async () => {
      const m = await machine(() => ({ credentials: [own], usedIds: [own.id, 'abab1212'] }))
      const reads = m.reads()
      m.remote.server.broadcast(told('abab1212', 'a secret of that user'))
      await eventually(() => m.reads() > reads)
      await eventually(() => m.hub.links.list()[0]!.otherCredentials?.length === 0)
    })

    it('starts a read at once, and lists nothing as gone that the host’s answer holds', async () => {
      let held = false
      const m = await machine(() => (held ? [own, cred('abab1212', 'agent-script')] : [own]))
      const reads = m.reads()
      held = true
      m.remote.server.broadcast(told('abab1212', 'a secret of that user'))
      await eventually(() => m.reads() > reads)
      await eventually(() => m.hub.links.list()[0]!.otherCredentials?.length === 1)
      expect(m.hub.links.list()[0]!.otherCredentials).toEqual([{ id: 'abab1212', label: 'agent-script', created: 7, replaced: false, hubsName: false }])
    })

    it('does not list this hub’s own credential, told as any other is, and lists one that only reuses its id', async () => {
      let stopped = false
      const m = await machine(() => {
        if (stopped) throw new Error('the host stopped')
        return [own]
      })
      stopped = true
      const byKey = (key: LinkKeyPair) => usedEvent({ id: 'cccc3333', publicKey: key.publicKey.text, label, created: 9, replaced: false })
      m.remote.server.broadcast(byKey(HUB_KEY))
      m.remote.server.broadcast(told('cccc3333', 'another secret', { label, nonce: 'b3RoZXJub25jZQ' }))
      const listed = { id: 'cccc3333', label, created: 9, replaced: false, hubsName: true }
      await eventually(() => (m.hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
      expect(m.hub.links.list()[0]!.otherCredentials).toEqual([listed])
      const others = newLinkKey()
      m.remote.server.broadcast(byKey(others))
      m.remote.server.broadcast(byKey(others))
      await eventually(() => m.hub.links.list()[0]!.otherCredentials?.length === 2)
      expect(m.hub.links.list()[0]!.otherCredentials).toEqual([listed, listed])
      expect(JSON.stringify(m.hub.links.list()[0])).not.toContain(others.publicKey.text)
    })

    it('drops an event it cannot read, and lists the one it can', async () => {
      let stopped = false
      const m = await machine(() => {
        if (stopped) throw new Error('the host stopped')
        return [own]
      })
      stopped = true
      m.remote.server.broadcast({ type: 'host_credential_used', credential: { id: 'zz', label: 'x', created: 1, replaced: false, nonce: 'bm9uY2Vub25jZQ', check: 'x' } } as never)
      m.remote.server.broadcast({ type: 'host_credential_used', credential: { id: 'abab1212', label: 'x', created: 1, replaced: false, nonce: 'short', check: 'x' } } as never)
      m.remote.server.broadcast(told('dddd4444', 'x'))
      await eventually(() => (m.hub.links.list()[0]!.otherCredentials?.length ?? 0) > 0)
      expect(m.hub.links.list()[0]!.otherCredentials?.map((c) => c.id)).toEqual(['dddd4444'])
    })

    it('keeps what it was told when a host that started again has no record of it, and drops it when the host has', async () => {
      let ids: string[] | undefined = []
      let listed: ListedCredential[] = [own]
      const remote = await remoteHost(0, new Store(), { credentials: () => ({ credentials: listed, usedIds: ids }) })
      const hub = await hubHost(() => lineFor(remote.port, { pairedAs: label, others: [] }), new Store(), true, { credentialsMs: 60_000 })
      await eventually(() => hub.links.list()[0]!.otherCredentials !== null)
      remote.server.broadcast(told('abab1212', 'a secret of that user'))
      await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 1)
      expect(hub.links.list()[0]!.otherCredentials?.[0]).toMatchObject({ id: 'abab1212', gone: true })
      ids = ['abab1212']
      remote.server.broadcast(told('abab1212', 'a secret of that user', { nonce: 'c2Vjb25kbm9uY2U' }))
      await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 0)
      ids = undefined
      listed = [own]
      remote.server.broadcast(told('dddd4444', 'x'))
      await eventually(() => hub.links.list()[0]!.otherCredentials?.length === 0)
    })

    it('asks the host for one read in flight and one waiting, whatever the number of events it is told of', async () => {
      const m = await machine(() => [own])
      const before = m.reads()
      for (let i = 0; i < 20; i++) m.remote.server.broadcast(told('abab1212', `secret ${i}`, { nonce: `bm9uY2Vub25jZQ${i}` }))
      await eventually(() => m.hub.links.list()[0]!.otherCredentials?.length === 0)
      await new Promise((r) => setTimeout(r, 100))
      expect(m.reads() - before).toBeLessThanOrEqual(3)
    })

    it('is not passed on to a window of the hub', async () => {
      const m = await machine(() => [own])
      const u = await ui(m.hub.port)
      m.remote.server.broadcast(told('abab1212', 'a secret of that user'))
      await new Promise((r) => setTimeout(r, 150))
      expect(u.events().some((e) => e.type === 'host_credential_used')).toBe(false)
    })
  })
})
