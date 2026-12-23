import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { PriorDiscovery, Tool } from '@modelcontextprotocol/client'
import type { AppProcess } from './app-process.js'
import type { ScannedApp } from './discovery.js'
import { appIdRefusal, type AppManifest } from './manifest.js'
import type { AppRef } from './ref.js'
import type { AppCaller } from './runtime-types.js'
import type { Audience } from './visibility.js'

export type Scope = { key: string; projectId: string | null; root: string; trusted: boolean }

export type Life = {
  proc: AppProcess | null
  starting: Promise<AppProcess> | null
  spawning: AppProcess | null
  failures: number
  retryAt: number
  lastError: string | null
  gaveUp: boolean
  gaveUpStamp: string | null
  revivedBySave: boolean
  verdict: PriorDiscovery | undefined
  epoch: number
  inflight: number
  idleWaiters: (() => void)[]
  stamp: string | null
  loaded: string | null
  idle: NodeJS.Timeout | null
  tools: AppTool[] | null
  toolWarnings: string[]
  known: AppTool[] | null
  pipeId: number
  busy: { pipeId: number; reason: string } | null
}

export type AppTool = { tool: Tool; visibility: Audience[] }

export type Blocker = { kind: 'invalid' | 'untrusted' | 'off' | 'removing' | 'failed'; reason: string }

export function resetLife(L: Life): void {
  Object.assign(L, { failures: 0, retryAt: 0, lastError: null, gaveUp: false, gaveUpStamp: null, verdict: undefined })
}

export type OpenRun = {
  entry: AppEntry
  pipeId: number
  tool: string
  caller: AppCaller
  abort: AbortController
}

export type AppEntry = {
  ref: AppRef
  scope: Scope
  found: ScannedApp
  dir: string
  manifest: AppManifest | null
  error: string | null
  warnings: string[]
  life: Life
}

export const addonOf = (e: AppEntry) => ({ ...e.ref, root: e.found.root === true })

export function keepsVersions(e: AppEntry): boolean {
  return e.ref.projectId === null || (e.found.root === true && !existsSync(join(e.dir, '.git')))
}

export const invalidReason = (e: { error?: string | null }): string => `This add-on's manifest is invalid: ${e.error ?? 'unknown error'}`

export function newEntry(scope: Scope, found: ScannedApp, reservedIds: readonly string[]): AppEntry {
  let { manifest, error } = found
  const refusal = manifest && appIdRefusal(manifest.id, reservedIds)
  if (refusal) {
    error = refusal
    manifest = null
  }
  return {
    ref: { projectId: scope.projectId, appId: found.folder },
    scope,
    found,
    dir: found.dir,
    manifest,
    error,
    warnings: found.warnings,
    life: {
      proc: null,
      starting: null,
      spawning: null,
      failures: 0,
      retryAt: 0,
      lastError: null,
      gaveUp: false,
      gaveUpStamp: null,
      revivedBySave: false,
      verdict: undefined,
      epoch: 0,
      inflight: 0,
      idleWaiters: [],
      stamp: null,
      loaded: null,
      idle: null,
      tools: null,
      toolWarnings: [],
      known: null,
      pipeId: 0,
      busy: null,
    },
  }
}
