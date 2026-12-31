import { randomBytes } from 'node:crypto'
import { errorMessage, type MachineInfo } from '@cc/protocol'
import { asObj } from '../kernel/json-value.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { credentialCheck, verifierOf } from '../lifecycle/serve-credentials.js'
import type { LinkDeps } from '../links/link-deps.js'
import type { LinkedMachineConnection } from '../links/linked-machine-connection.js'
import type { RemoteClient, RemoteRefusal } from '../links/remote-client.js'
import { credentialsOf, type ConnectionLine, type Endpoint, type RemoteCredential } from '../links/tunnel.js'
import { CREDENTIAL_FILE_UNREADABLE } from '../transport/host-proof.js'

const CREDENTIALS_MS = 30_000
const OTHER_CREDENTIALS_SHOWN = 32
const REVOKED_KEPT_MS = 60 * DAY_MS
const REPORTED_USED_KEPT = 64

const withoutGone = ({ gone: _gone, ...c }: RemoteCredential): RemoteCredential => c

export class CredentialsThere {
  private ownTaken = false
  private revokedHere = new Set<string>()
  private revokedAt = new Map<string, number>()
  private listed: RemoteCredential[] | null = null
  private pairedHere = new Map<string, string | null>()
  private usedUnderHubLabels: RemoteCredential[] = []
  private reportedUsed: { key: string; seq: number; settled: boolean; answered: boolean; credential: RemoteCredential }[] = []
  private reportSeq = 0
  private reportRead: Promise<void> | null = null
  private reportReadAgain = false
  private fileUnreadable = false
  private read: (() => Promise<void>) | null = null
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly link: Pick<LinkedMachineConnection, 'id' | 'name' | 'record' | 'endpoint' | 'status' | 'client' | 'stopped'>,
    private readonly deps: Pick<LinkDeps, 'registry' | 'log'> & { credentialsMs?: number },
    private readonly changed: () => void,
  ) {
    for (const [credential, at] of Object.entries(link.record.revoked ?? {})) {
      if (Date.now() - at >= REVOKED_KEPT_MS) continue
      this.revokedAt.set(credential, at)
      this.revokedHere.add(credential)
    }
  }

  opensWith({ line, token }: Endpoint): void {
    if (line.credential) this.pairedHere.set(line.credential, token ? verifierOf(token) : null)
  }

  refusedHere({ reason }: RemoteRefusal & { code: 4001 }, client: RemoteClient): string | null {
    if (reason === 'credential withdrawn') {
      if (client.credential !== undefined && client.credential === this.link.endpoint?.line.credential) {
        this.ownTaken = true
        this.deps.log?.(`[links] ${this.link.name}: its host closed the link, this computer's credential there was withdrawn; pairing again`)
      }
      return `${this.link.name} withdrew this computer's credential there`
    }
    if (reason !== CREDENTIAL_FILE_UNREADABLE) return null
    this.fileUnreadable = true
    return `${this.link.name} cannot read its credential file`
  }

  heard(raw: Record<string, unknown>): boolean {
    if (raw.type !== 'host_credential_used') return false
    this.used(raw.credential)
    return true
  }

  async revoked(id: string): Promise<void> {
    this.revokedHere.add(id)
    this.rememberRevoked(id)
    await this.read?.()
  }

  info(): Pick<MachineInfo, 'otherCredentials' | 'otherCredentialsMore' | 'ownCredentialGone' | 'credentialFileUnreadable'> {
    const line = this.link.endpoint?.line
    const all = this.listed ?? line?.others ?? null
    const credentialFileUnreadable = this.fileUnreadable
    const connected = this.link.status === 'connected'
    const told = this.reportedUsed.filter((r) => (r.settled || !connected) && !this.revokedHere.has(r.credential.id)).map((r) => (r.answered ? r.credential : withoutGone(r.credential)))
    if (!connected || !line || !all) {
      const gone = told.slice(0, OTHER_CREDENTIALS_SHOWN).map(({ check: _check, own: _own, ...c }) => ({ ...c, hubsName: !!line?.pairedAs && c.label === line.pairedAs }))
      return { otherCredentials: gone.length ? gone : null, otherCredentialsMore: 0, ownCredentialGone: this.ownTaken, credentialFileUnreadable }
    }
    const named = new Set(all.filter((c) => c.own !== true).map((c) => c.id))
    const others = [...all, ...this.notPairedHere(line, all), ...told.filter((c) => !named.has(c.id))].filter((c) => !this.isCurrent(c, line) && !this.revokedHere.has(c.id))
    const shown = others.slice(0, OTHER_CREDENTIALS_SHOWN).map(({ check: _check, own: _own, ...c }) => ({ ...c, hubsName: !!line.pairedAs && c.label === line.pairedAs }))
    const ownGone = this.listed !== null && !!line.credential && !this.listed.some((c) => this.isCurrent(c, line) && !c.gone)
    const more = others.slice(OTHER_CREDENTIALS_SHOWN).filter((c) => !c.gone).length
    return { otherCredentials: shown, otherCredentialsMore: more, ownCredentialGone: ownGone || this.ownTaken, credentialFileUnreadable }
  }

  private rememberRevoked(id: string): void {
    this.revokedAt.set(id, Date.now())
    for (const [credential, at] of this.revokedAt) if (Date.now() - at >= REVOKED_KEPT_MS) this.revokedAt.delete(credential)
    this.deps.registry.setRevoked?.(this.link.id, Object.fromEntries(this.revokedAt))
  }

  private forgetRevoked(known: ReadonlySet<unknown>, listed: readonly RemoteCredential[], readStartedAt: number): void {
    let changed = false
    for (const [credential, at] of this.revokedAt) {
      if (at >= readStartedAt || known.has(credential) || listed.some((c) => c.id === credential) || this.link.endpoint?.line.others?.some((c) => c.id === credential)) continue
      this.revokedAt.delete(credential)
      this.revokedHere.delete(credential)
      changed = true
    }
    if (changed) this.deps.registry.setRevoked?.(this.link.id, Object.fromEntries(this.revokedAt))
  }

  private keyOf(c: RemoteCredential): string {
    return `${c.id}:${c.check ?? ''}`
  }

  private isPairedHere(c: RemoteCredential): boolean {
    if (!this.pairedHere.has(c.id)) return false
    return c.own ?? true
  }

  private isCurrent(c: RemoteCredential, line: ConnectionLine): boolean {
    return !!line.credential && c.id === line.credential && this.isPairedHere(c)
  }

  private ownOf(list: RemoteCredential[] | null, nonce: string): RemoteCredential[] | null {
    return (
      list?.map((c) => {
        const verifier = this.pairedHere.get(c.id)
        return c.check === undefined || !verifier ? c : { ...c, own: c.check === credentialCheck(verifier, nonce) }
      }) ?? null
    )
  }

  private notPairedHere(line: ConnectionLine, listed: readonly RemoteCredential[]): RemoteCredential[] {
    if (!line.pairedAs) return []
    const first = this.usedUnderHubLabels.findIndex((u) => this.isPairedHere(u))
    if (first < 0) return []
    const named = new Set(listed.map((c) => this.keyOf(c)))
    return this.usedUnderHubLabels
      .slice(first)
      .filter((u) => u.label === line.pairedAs && !this.isPairedHere(u) && !named.has(this.keyOf(u)))
      .map((u) => ({ id: u.id, label: u.label, created: u.created, replaced: false, gone: true, ...(u.check ? { check: u.check } : {}), ...(u.own !== undefined ? { own: u.own } : {}) }))
  }

  private used(raw: unknown): void {
    const o = asObj(raw)
    const nonce = typeof o.nonce === 'string' && o.nonce.length >= 8 && o.nonce.length <= 64 ? o.nonce : null
    const check = typeof o.check === 'string' && o.check.length <= 64 ? o.check : null
    const c = credentialsOf([{ ...o, gone: true }])?.[0]
    if (!c || !nonce || !check || this.link.stopped) return
    const mine = this.pairedHere.get(c.id)
    if (mine && check === credentialCheck(mine, nonce)) return
    if (this.revokedHere.has(c.id)) return
    const key = `${c.id}:${nonce}`
    if (this.reportedUsed.some((r) => r.key === key)) return
    const seq = ++this.reportSeq
    this.reportedUsed = [...this.reportedUsed, { key, seq, settled: false, answered: false, credential: { id: c.id, label: c.label, created: c.created, replaced: c.replaced, gone: true, own: false } }].slice(-REPORTED_USED_KEPT)
    const read = this.read
    const settle = () => {
      const entry = this.reportedUsed.find((r) => r.seq === seq)
      if (!entry) return
      entry.settled = true
      this.changed()
    }
    if (!read) return settle()
    void this.readForReported(read).then(settle, settle)
  }

  private readForReported(read: () => Promise<void>): Promise<void> {
    if (this.reportRead) {
      this.reportReadAgain = true
      return this.reportRead
    }
    const run = async () => {
      do {
        this.reportReadAgain = false
        await read()
      } while (this.reportReadAgain)
    }
    const p = run().finally(() => {
      this.reportRead = null
    })
    this.reportRead = p
    return p
  }

  watch(client: RemoteClient): void {
    clearInterval(this.timer)
    this.listed = null
    this.fileUnreadable = false
    const stop = () => {
      clearInterval(this.timer)
      if (this.read === read) this.read = null
    }
    const read = async (): Promise<void> => {
      if (this.link.client !== client || !client.connected) return stop()
      const startedAt = Date.now()
      const told = this.reportSeq
      try {
        const nonce = randomBytes(16).toString('base64url')
        const r = asObj(await client.call('host.credentials', { nonce }))
        if (this.link.client !== client) return
        const listed = this.ownOf(credentialsOf(r.credentials), nonce)
        const unreadable = typeof r.unreadable === 'string'
        if (listed === null && !unreadable) {
          if (this.fileUnreadable) {
            this.fileUnreadable = false
            this.changed()
          }
          return stop()
        }
        const before = JSON.stringify(this.info())
        if (listed) {
          const known = new Set(Array.isArray(r.usedIds) ? r.usedIds : [])
          this.reportedUsed = this.reportedUsed.filter((u) => u.seq > told || !known.has(u.credential.id))
          this.forgetRevoked(known, listed, startedAt)
          for (const u of this.reportedUsed) if (u.seq <= told) u.answered = true
        }
        if (listed) this.listed = listed
        this.fileUnreadable = unreadable
        this.usedUnderHubLabels = this.ownOf(credentialsOf(r.usedUnderHubLabels), nonce) ?? []
        if (JSON.stringify(this.info()) !== before) this.changed()
      } catch (err) {
        this.deps.log?.(`[links] ${this.link.name}: could not read its full credentials: ${errorMessage(err)}`)
      }
    }
    this.read = read
    void read()
    this.timer = setInterval(() => void read(), this.deps.credentialsMs ?? CREDENTIALS_MS)
    this.timer.unref?.()
  }
}
