import { randomBytes } from 'node:crypto'
import { MACHINE_ID_RE } from '@cc/protocol'
import { ROLE_WORDS } from '../kernel/address.js'

export function isMachineId(value: string): boolean {
  return MACHINE_ID_RE.test(value)
}

export function qualify(machine: string, id: string): string {
  return `${machine}.${id}`
}

export function splitQualified(value: string): { machine: string; id: string } | null {
  const dot = value.indexOf('.')
  if (dot <= 0 || dot === value.length - 1) return null
  const machine = value.slice(0, dot)
  return isMachineId(machine) ? { machine, id: value.slice(dot + 1) } : null
}

export function findMachine<M extends { id: string }>(machines: Iterable<M>, id: string): M | null {
  for (const m of machines) if (m.id === id) return m
  return null
}

export function qualifiedMachine<M extends { id: string }>(machines: Iterable<M>, value: string): { machine: M; id: string } | null {
  const split = splitQualified(value)
  const machine = split ? findMachine(machines, split.machine) : null
  return split && machine ? { machine, id: split.id } : null
}

const SLOT = 2 ** 32

export function encodeNumber(slot: number, n: number): number {
  if (!Number.isSafeInteger(n) || n < 0 || n >= SLOT) throw new Error(`Cannot qualify the number ${n}`)
  if (!Number.isSafeInteger(slot) || slot < 1) throw new Error(`Not a machine slot: ${slot}`)
  return -(slot * SLOT + n)
}

export function decodeNumber(value: number): { slot: number; n: number } | null {
  if (!Number.isSafeInteger(value) || value >= 0) return null
  const v = -value
  const slot = Math.floor(v / SLOT)
  if (slot < 1) return null
  return { slot, n: v - slot * SLOT }
}

export function newMachineId(name: string, taken: ReadonlySet<string>): string {
  return unique(slugOf(name) ?? `m-${randomBytes(3).toString('hex')}`, taken) ?? `m-${randomBytes(4).toString('hex')}`
}

export function hubLabel(name: string, machines: Iterable<string>): string {
  return unique(slugOf(name) ?? 'hub', new Set([...machines, ...ROLE_WORDS])) ?? 'hub'
}

export function ownHubLabel(d: { hubSelf?: () => { name: string }; registry: { list(): readonly { id: string }[] } }): string | null {
  const self = d.hubSelf?.()
  return self ? hubLabel(self.name, d.registry.list().map((r) => r.id)) : null
}

export function labelHere(offered: string | null, name: string, taken: Iterable<string>): string {
  const t = new Set([...taken, ...ROLE_WORDS])
  return (offered === null ? null : unique(offered, t)) ?? hubLabel(name, t)
}

function slugOf(name: string): string | null {
  const slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 24)
  return slug && MACHINE_ID_RE.test(slug) ? slug : null
}

function unique(base: string, taken: ReadonlySet<string>): string | null {
  if (!taken.has(base)) return base
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`
  return null
}
