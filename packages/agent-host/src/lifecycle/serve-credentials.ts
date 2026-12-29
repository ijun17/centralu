import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { asObj } from '../kernel/json-value.js'
import { errnoCode } from '../os/errors.js'
import { sleepSync } from '../timing.js'
import { parseLinkPublicKey } from '../transport/link-keys.js'
import { CREDENTIAL_ID_RE, CREDENTIAL_LABEL_RE } from './credential-id.js'
import { DAY_MS } from '../kernel/time-constants.js'

export { CREDENTIAL_ID_RE, CREDENTIAL_LABEL_RE }

const VERIFIER_RE = /^[0-9a-f]{64}$/

function isListedEntry(f: Record<string, unknown>): f is Record<string, unknown> & { id: string; label: string; verifier: string } {
  return (
    typeof f.id === 'string' && CREDENTIAL_ID_RE.test(f.id) &&
    typeof f.label === 'string' && CREDENTIAL_LABEL_RE.test(f.label) &&
    typeof f.verifier === 'string' && VERIFIER_RE.test(f.verifier)
  )
}

function isKeyEntry(f: Record<string, unknown>): f is Record<string, unknown> & { id: string; label: string; publicKey: string } {
  return (
    typeof f.id === 'string' && CREDENTIAL_ID_RE.test(f.id) &&
    typeof f.label === 'string' && CREDENTIAL_LABEL_RE.test(f.label) &&
    parseLinkPublicKey(f.publicKey) !== null
  )
}

export type KeyCredential = {
  id: string
  label: string
  publicKey: string
  created?: number
  replaced?: boolean
}

export type FullCredential = {
  id: string
  label: string
  verifier: string
  created?: number
  replaced?: boolean
  via?: string
}

export function verifierOf(credential: string): string {
  return createHash('sha256').update(credential).digest('hex')
}

export function credentialCheck(verifier: string, nonce: string): string {
  return createHmac('sha256', verifier).update(`centralu credential check v1\0${nonce}`).digest('base64url')
}

export type CredentialsRead = {
  full: FullCredential[]
  open: FullCredential[]
  unreadable: { code: string; since: number } | null
  keys?: KeyCredential[]
  openKeys?: KeyCredential[]
}

export function readCredentialFile(
  path: string,
  read: (p: string) => string,
  pause: (ms: number) => void = sleepSync,
  now: () => number = Date.now,
): CredentialsRead {
  let code = ''
  const tries = failing.has(path) ? 1 : 5
  for (let i = 0; i < tries; i++) {
    if (i > 0) pause(10 * i)
    let parsed: unknown
    try {
      parsed = JSON.parse(read(path))
    } catch (e) {
      code = errnoCode(e) ?? 'EUNREADABLE'
      continue
    }
    failing.delete(path)
    refusedSince.delete(path)
    const o = asObj(parsed)
    if (o.v !== 2 || !Array.isArray(o.full)) {
      lastRead.delete(path)
      return { full: [], open: [], unreadable: null, keys: [], openKeys: [] }
    }
    const full = o.full.flatMap((e: unknown) => {
      const f = asObj(e)
      if (!isListedEntry(f)) return []
      const created = typeof f.created === 'number' && Number.isFinite(f.created) ? f.created : 0
      return [{ id: f.id, label: f.label, verifier: f.verifier, created, replaced: f.replaced === true, ...(typeof f.via === 'string' ? { via: f.via } : {}) }]
    })
    const keys = readKeyEntries(o.keys, full)
    lastRead.set(path, { full, keys, at: now() })
    return { full, open: full, unreadable: null, keys, openKeys: keys }
  }
  failing.add(path)
  if (code === 'ENOENT') {
    lastRead.delete(path)
    refusedSince.delete(path)
    return { full: [], open: [], unreadable: null, keys: [], openKeys: [] }
  }
  const since = refusedSince.get(path) ?? now()
  refusedSince.set(path, since)
  const last = lastRead.get(path)
  const kept = last && now() - last.at <= LAST_READ_KEPT_MS ? last : null
  return { full: [], open: kept?.full ?? [], unreadable: { code, since }, keys: [], openKeys: kept?.keys ?? [] }
}

function readKeyEntries(raw: unknown, full: readonly { id: string }[]): KeyCredential[] {
  if (!Array.isArray(raw)) return []
  const verifierIds = new Set(full.map((c) => c.id))
  return raw.flatMap((e: unknown) => {
    const f = asObj(e)
    if (!isKeyEntry(f) || verifierIds.has(f.id)) return []
    const created = typeof f.created === 'number' && Number.isFinite(f.created) ? f.created : 0
    return [{ id: f.id, label: f.label, publicKey: f.publicKey, created, replaced: f.replaced === true }]
  })
}

export type ListedCredential = { id: string; label: string; created: number; replaced: boolean; gone?: boolean; check?: string; publicKey?: string }

export class UsedCredentials {
  private seq = 0
  private rank = 0
  private readonly used = new Map<string, Kept>()

  constructor(private readonly max = 256) {}

  saw(c: FullCredential | KeyCredential): UsedRecord | null {
    if ('verifier' in c && c.via === 'handover') return null
    const rec: UsedRecord = { id: c.id, ...secretOf(c), label: c.label, created: c.created ?? 0, replaced: c.replaced === true }
    const key = keyOf(rec)
    if (this.used.has(key)) return null
    this.used.set(key, { ...rec, seq: ++this.seq, rank: ++this.rank })
    this.trim()
    return rec
  }

  load(records: readonly UsedRecord[]): void {
    for (const r of records) {
      const key = keyOf(r)
      const known = this.used.get(key)
      if (!known) this.used.set(key, { ...r, seq: ++this.seq, rank: ++this.rank })
      else {
        if (r.goneAt !== undefined) known.goneAt = Math.min(known.goneAt ?? r.goneAt, r.goneAt)
        else {
          known.rank = ++this.rank
          delete known.goneAt
        }
      }
    }
    this.trim()
  }

  ids(): string[] {
    return [...new Set([...this.used.values()].map((u) => u.id))]
  }

  records(): UsedRecord[] {
    return [...this.used.values()].sort((a, b) => a.rank - b.rank).map(({ seq: _seq, rank: _rank, ...r }) => r)
  }

  settle(listed: readonly { id: string; verifier?: string; publicKey?: string }[], now: number): { noted: UsedRecord[]; restored: UsedRecord[]; dropped: number } {
    const noted: UsedRecord[] = []
    const restored: UsedRecord[] = []
    let dropped = 0
    for (const [key, u] of this.used) {
      if (listed.some((c) => c.id === u.id && sameSecretOf(c, u))) {
        if (u.goneAt !== undefined) {
          delete u.goneAt
          u.rank = ++this.rank
          restored.push(plainRecord(u))
        }
        continue
      }
      if (u.goneAt === undefined) {
        u.goneAt = now
        noted.push({ ...plainRecord(u), goneAt: now })
      } else if (now - u.goneAt >= WITHDRAWN_KEPT_MS) {
        this.used.delete(key)
        dropped++
      }
    }
    return { noted, restored, dropped }
  }

  private trim(): void {
    if (this.used.size <= this.max) return
    const byRank = [...this.used].sort(([, a], [, b]) => a.rank - b.rank)
    for (const [key] of byRank.slice(0, this.used.size - this.max)) this.used.delete(key)
  }

  gone(listed: readonly { id: string; label?: string; replaced?: boolean; verifier?: string; publicKey?: string }[], nonce?: string): ListedCredential[] {
    const all = [...this.used.values()].map((u) => [u.id, u] as const)
    return [...this.used.values()].flatMap((u) => {
      const id = u.id
      if (listed.some((c) => c.id === id && sameSecretOf(c, u))) return []
      const next = all.filter(([, s]) => s.label === u.label && s.seq > u.seq).sort(([, a], [, b]) => a.seq - b.seq)[0]
      if (next && !next[1].replaced) return []
      if (!next && listed.some((c) => c.label === u.label && c.replaced === false)) return []
      return [{ id, label: u.label, created: u.created, replaced: u.replaced, gone: true, ...secretFields(u, nonce) }]
    })
  }

  underHubLabels(nonce?: string): UsedUnderHubLabel[] {
    return [...this.used.values()]
      .filter((u) => u.label.startsWith('hub:'))
      .sort((a, b) => a.seq - b.seq)
      .map((u) => ({ id: u.id, label: u.label, created: u.created, ...secretFields(u, nonce) }))
  }
}

function sameSecretOf(c: { verifier?: string; publicKey?: string }, u: { verifier?: string; publicKey?: string }): boolean {
  if (c.verifier === undefined && c.publicKey === undefined) return true
  return u.verifier !== undefined ? c.verifier === u.verifier : c.publicKey === u.publicKey
}

function secretFields(u: { verifier?: string; publicKey?: string }, nonce: string | undefined): { check?: string; publicKey?: string } {
  if (u.verifier !== undefined) return nonce ? { check: credentialCheck(u.verifier, nonce) } : {}
  return u.publicKey !== undefined ? { publicKey: u.publicKey } : {}
}

function secretOf(c: { verifier?: string; publicKey?: string }): { verifier?: string; publicKey?: string } {
  return c.verifier !== undefined ? { verifier: c.verifier } : c.publicKey !== undefined ? { publicKey: c.publicKey } : {}
}

export type UsedUnderHubLabel = { id: string; label: string; created: number; check?: string; publicKey?: string }

export type UsedRecord = { id: string; verifier?: string; publicKey?: string; label: string; created: number; replaced: boolean; goneAt?: number }

export const WITHDRAWN_KEPT_MS = 7 * DAY_MS

const keyOf = (c: { id: string; verifier?: string; publicKey?: string }): string => (c.verifier !== undefined ? `${c.id}:${c.verifier}` : `${c.id}:key:${c.publicKey}`)

function plainRecord(u: UsedRecord): UsedRecord {
  return { id: u.id, ...secretOf(u), label: u.label, created: u.created, replaced: u.replaced }
}

type Kept = UsedRecord & { seq: number; rank: number }

export function encodeUsedRecord(r: UsedRecord): string {
  return `${JSON.stringify({ v: 1, id: r.id, ...secretOf(r), label: r.label, created: r.created, replaced: r.replaced, ...(r.goneAt !== undefined ? { goneAt: r.goneAt } : {}) })}\n`
}

export function parseUsedRecords(text: string): UsedRecord[] {
  return text.split('\n').flatMap((line): UsedRecord[] => {
    if (line.trim() === '') return []
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return []
    }
    const f = asObj(parsed)
    if (f.v !== 1) return []
    const created = typeof f.created === 'number' && Number.isFinite(f.created) ? f.created : 0
    const goneAt = typeof f.goneAt === 'number' && Number.isFinite(f.goneAt) && f.goneAt > 0 ? f.goneAt : undefined
    const rest = { created, replaced: f.replaced === true, ...(goneAt !== undefined ? { goneAt } : {}) }
    if (f.verifier !== undefined && f.publicKey === undefined) return isListedEntry(f) ? [{ id: f.id, verifier: f.verifier, label: f.label, ...rest }] : []
    if (f.publicKey !== undefined && f.verifier === undefined) return isKeyEntry(f) ? [{ id: f.id, publicKey: f.publicKey, label: f.label, ...rest }] : []
    return []
  })
}

export function usedEvent(r: UsedRecord, nonce: string = randomBytes(16).toString('base64url')) {
  const credential: { id: string; label: string; created: number; replaced: boolean; nonce?: string; check?: string; publicKey?: string } = {
    id: r.id,
    label: r.label,
    created: r.created,
    replaced: r.replaced,
    ...(r.verifier !== undefined ? { nonce, check: credentialCheck(r.verifier, nonce) } : { publicKey: r.publicKey }),
  }
  return { type: 'host_credential_used' as const, credential }
}

export type CredentialsReport = { credentials: ListedCredential[] | null; unreadable: string | null; usedUnderHubLabels: UsedUnderHubLabel[]; usedIds: string[] }

export function credentialsReport(
  path: string,
  read: (p: string) => string,
  used: UsedCredentials,
  nonce?: string,
  onListed?: (listed: readonly { id: string; verifier?: string; publicKey?: string }[]) => void,
): CredentialsReport {
  let listed = readListing(path, read)
  const unreadable = listed ? null : readCredentialFile(path, read).unreadable?.code ?? null
  if (!listed && unreadable === null) listed = readListing(path, read)
  if (listed) onListed?.(listed)
  const shown = listed?.map(({ verifier, publicKey, ...c }) => ({ ...c, ...secretFields({ verifier, publicKey }, nonce) }))
  return { credentials: listed && shown ? [...shown, ...used.gone(listed, nonce)] : null, unreadable, usedUnderHubLabels: used.underHubLabels(nonce), usedIds: used.ids() }
}

function readListing(path: string, read: (p: string) => string): (ListedCredential & { verifier?: string })[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(read(path))
  } catch {
    return null
  }
  const o = asObj(parsed)
  if (o.v !== 2 || !Array.isArray(o.full)) return null
  const full = o.full.flatMap((e: unknown) => {
    const f = asObj(e)
    if (!isListedEntry(f)) return []
    const created = typeof f.created === 'number' && Number.isFinite(f.created) ? f.created : 0
    return [{ id: f.id, label: f.label, created, replaced: f.replaced === true, verifier: f.verifier }]
  })
  const keys = readKeyEntries(o.keys, full).map((k) => ({ id: k.id, label: k.label, created: k.created ?? 0, replaced: k.replaced === true, publicKey: k.publicKey }))
  return [...full, ...keys]
}

export const LAST_READ_KEPT_MS = 5_000

const lastRead = new Map<string, { full: FullCredential[]; keys: KeyCredential[]; at: number }>()

const refusedSince = new Map<string, number>()

const failing = new Set<string>()

export function isFullCredential(full: readonly FullCredential[], given: string): FullCredential | null {
  const found = matchCredential(full, given)
  return found && found.via !== 'handover' ? found : null
}

export function isHandoverCredential(full: readonly FullCredential[], given: string): FullCredential | null {
  const found = matchCredential(full, given)
  return found && found.via === 'handover' ? found : null
}

export function matchCredential<C extends { verifier: string }>(listed: readonly C[], given: string): C | null {
  const mine = Buffer.from(verifierOf(given), 'hex')
  let found: C | null = null
  for (const c of listed) {
    const theirs = Buffer.from(c.verifier, 'hex')
    if (theirs.length === mine.length && timingSafeEqual(theirs, mine)) found = c
  }
  return found
}
