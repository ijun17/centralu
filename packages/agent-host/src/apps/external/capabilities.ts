import { z } from 'zod'
import type { AppRef } from './ref.js'
import { appKeyOf } from '@cc/protocol'

export const HOST_CAPABILITIES = ['sessions.list', 'git.status'] as const
export const HostCapability = z.enum(HOST_CAPABILITIES)
export type HostCapability = z.infer<typeof HostCapability>

export function isHostCapability(name: string): name is HostCapability {
  return HostCapability.safeParse(name).success
}

export function hostCapabilityText(name: HostCapability, scope: 'project' | 'user'): string {
  switch (name) {
    case 'sessions.list':
      return scope === 'project'
        ? "read the list of this project's sessions (the names you see in the sidebar and their states, not the conversations)"
        : 'read the list of all your sessions (the names you see in the sidebar and their states, not the conversations)'
    case 'git.status':
      return "read this project's git branch and changed files"
  }
}

export type Capability =
  | { kind: 'agent'; tool: string }
  | { kind: 'app'; target: AppRef }
  | { kind: 'host'; name: HostCapability }

export function capabilityKey(c: Capability): string {
  switch (c.kind) {
    case 'agent':
      return `agent:${c.tool}`
    case 'app':
      return `app:${appKeyOf(c.target)}`
    case 'host':
      return `host:${c.name}`
  }
}

export type CapabilityDecision = {
  capability: string
  text: string
  decision: 'allow' | 'deny'
  decidedAt: number
}

export type CapabilityBook = {
  get(app: AppRef, capability: string): CapabilityDecision | null
  forget(app: AppRef, capability: string): void
  list(app: AppRef): CapabilityDecision[]
}

export function memoryCapabilityBook(given: readonly { app: AppRef; decision: CapabilityDecision }[] = []): CapabilityBook {
  const key = (app: AppRef) => appKeyOf(app.projectId, app.appId)
  const rows = new Map<string, Map<string, CapabilityDecision>>()
  for (const { app, decision } of given) rows.set(key(app), (rows.get(key(app)) ?? new Map<string, CapabilityDecision>()).set(decision.capability, { ...decision }))
  return {
    get: (app, capability) => rows.get(key(app))?.get(capability) ?? null,
    forget: (app, capability) => void rows.get(key(app))?.delete(capability),
    list: (app) => [...(rows.get(key(app))?.values() ?? [])].map((d) => ({ ...d })),
  }
}
