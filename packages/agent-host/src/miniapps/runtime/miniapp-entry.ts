import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { PriorDiscovery, Tool } from '@modelcontextprotocol/client'
import type { MiniappProcess } from '../process/miniapp-process.js'
import type { ScannedMiniapp } from '../found/discovery.js'
import { realOs } from '../../os/real.js'
import { miniappIdRefusal, type MiniappManifest } from '../rules/manifest.js'
import type { MiniappRef } from '../rules/ref.js'
import type { RunRow } from '../rules/runs.js'
import type { MiniappCaller } from './runtime-types.js'
import type { Audience } from '../rules/visibility.js'

export type Scope = { key: string; projectId: string; root: string; trusted: boolean }

export type Life = {
  proc: MiniappProcess | null
  starting: Promise<MiniappProcess> | null
  spawning: MiniappProcess | null
  failures: number
  retryAt: number
  lastError: string | null
  gaveUp: boolean
  revivedBySave: boolean
  verdict: PriorDiscovery | undefined
  epoch: number
  inflight: number
  idleWaiters: (() => void)[]
  stamp: string | null
  loaded: string | null
  changedInLastStart: boolean
  idle: NodeJS.Timeout | null
  tools: MiniappTool[] | null
  toolWarnings: string[]
  known: MiniappTool[] | null
  pipeId: number
  busy: { pipeId: number; reason: string } | null
}

export type MiniappTool = { tool: Tool; visibility: Audience[] }

export type Blocker = { kind: 'invalid' | 'untrusted' | 'off' | 'failed'; reason: string; forPerson?: string }

export function resetLife(L: Life): void {
  Object.assign(L, { failures: 0, retryAt: 0, lastError: null, gaveUp: false, verdict: undefined })
}

export type OpenRun = {
  entry: MiniappEntry
  pipeId: number | null
  row: RunRow
  tool: string
  caller: MiniappCaller
  abort: AbortController
}

export type MiniappEntry = {
  ref: MiniappRef
  scope: Scope
  found: ScannedMiniapp
  dir: string
  manifest: MiniappManifest | null
  error: string | null
  warnings: string[]
  life: Life
}

export const miniappOf = (e: MiniappEntry) => ({ ...e.ref, root: e.found.root === true })

export function keepsVersions(e: MiniappEntry): boolean {
  return e.found.root === true && !existsSync(join(e.dir, '.git'))
}

export function reachesMiniapp(e: MiniappEntry, changedDir: string): boolean {
  const { paths } = realOs()
  const changed = join(e.scope.root, changedDir)
  return paths.inside(e.dir, changed) || (changedDir !== '' && paths.inside(changed, e.dir))
}

export const invalidReason = (e: { error?: string | null }): string => `This mini app's manifest is invalid: ${e.error ?? 'unknown error'}`

export function newEntry(scope: Scope, found: ScannedMiniapp, reservedIds: readonly string[]): MiniappEntry {
  let { manifest, error } = found
  const refusal = manifest && miniappIdRefusal(manifest.id, reservedIds)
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
      revivedBySave: false,
      verdict: undefined,
      epoch: 0,
      inflight: 0,
      idleWaiters: [],
      stamp: null,
      loaded: null,
      changedInLastStart: false,
      idle: null,
      tools: null,
      toolWarnings: [],
      known: null,
      pipeId: 0,
      busy: null,
    },
  }
}
