import { z } from 'zod'
import { isNewerVersion } from '../semver.js'
import { DEFAULT_SLEEP_AFTER_MINUTES } from './preferences.js'

export const REGISTRY_UNREACHABLE = 'Could not reach the registry — check the network'

export const UpdateStatus = z.object({
  current: z.string(),
  latest: z.string().nullable().default(null),
  newer: z.boolean().default(false),
  auto: z.boolean().default(true),
  autoApply: z.boolean().default(false),
  phase: z
    .enum(['idle', 'checking', 'updating', 'waiting_for_npm', 'restart_required', 'failed'])
    .default('idle')
    .catch('updating'),
  error: z.string().nullable().default(null),
  checkedAt: z.number().nullable().default(null),
})
export type UpdateStatus = z.infer<typeof UpdateStatus>

export const RelaunchCheck = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
  version: z.string().optional(),
  restartsHost: z.boolean().optional(),
  idleReported: z.boolean().optional(),
})
export type RelaunchCheck = z.infer<typeof RelaunchCheck>

export type ApplyOffer =
  | { kind: 'apply' }
  | { kind: 'restart'; reason?: string }
  | { kind: 'current' }

export function applyOffer(update: UpdateStatus, windowVersion: string, relaunch: RelaunchCheck | null | undefined): ApplyOffer {
  if (update.latest && !isNewerVersion(update.latest, windowVersion)) return { kind: 'current' }
  if (!relaunch?.ready) return { kind: 'restart', ...(relaunch?.reason ? { reason: relaunch.reason } : {}) }
  const disk = relaunch.version
  if (!disk) return { kind: 'restart', reason: 'The Centralu on disk does not say which version it is, so relaunching could start any build.' }
  if (!isNewerVersion(disk, windowVersion)) {
    return { kind: 'restart', reason: `The Centralu on disk is ${disk}, not newer than this window (${windowVersion}); relaunching would not start the update.` }
  }
  if (update.latest && !sameVersion(disk, update.latest)) {
    return { kind: 'restart', reason: `The Centralu on disk is ${disk}, not the installed ${update.latest}; relaunching would start another build.` }
  }
  return { kind: 'apply' }
}

function sameVersion(a: string, b: string): boolean {
  return !isNewerVersion(a, b) && !isNewerVersion(b, a)
}

export function installedUpdate(update: UpdateStatus | null, windowVersion: string, relaunch: RelaunchCheck | null | undefined): UpdateStatus | null {
  const disk = waitingOnDisk(update, windowVersion, relaunch)
  if (!disk) return update
  if (update?.phase === 'restart_required' && update.latest === disk.latest) return update
  if (update?.phase === 'updating' || update?.phase === 'waiting_for_npm') return update
  if (update?.phase === 'idle' && update.newer && update.latest && disk.latest && isNewerVersion(update.latest, disk.latest)) return update
  return disk
}

function waitingOnDisk(update: UpdateStatus | null, windowVersion: string, relaunch: RelaunchCheck | null | undefined): UpdateStatus | null {
  if (!relaunch?.ready || !relaunch.version || !isNewerVersion(relaunch.version, windowVersion)) return null
  return {
    current: update?.current ?? windowVersion,
    auto: update?.auto ?? true,
    autoApply: update?.autoApply ?? false,
    checkedAt: update?.checkedAt ?? null,
    latest: relaunch.version, newer: true, phase: 'restart_required', error: update?.phase === 'failed' ? update.error : null,
  }
}

export type AgentApplyVerdict = { ready: true; version?: string } | { ready: false; reason: string }

export function applyVerdict(update: UpdateStatus | null, windowVersion: string, relaunch: RelaunchCheck | null): AgentApplyVerdict {
  if (!relaunch) {
    return { ready: false, reason: 'A window that cannot relaunch itself answered (a browser window, or a desktop app whose agent host is not held by the background keeper).' }
  }
  const shown = installedUpdate(update, windowVersion, relaunch)
  const u = shown?.phase === 'idle' ? (waitingOnDisk(update, windowVersion, relaunch) ?? shown) : shown
  if (u?.phase === 'updating' || u?.phase === 'waiting_for_npm') {
    return { ready: false, reason: `The install of ${u.latest ?? 'the new version'} is still running; apply once it has finished.` }
  }
  if (!u || u.phase !== 'restart_required') {
    return { ready: false, reason: 'No update is installed to apply. Install one first (update_centralu with action install).' }
  }
  const offer = applyOffer(u, windowVersion, relaunch)
  if (offer.kind === 'current') {
    return { ready: false, reason: `The window already runs ${u.latest ?? windowVersion}; the agent host switches to it from the window's build bar.` }
  }
  if (offer.kind === 'restart') {
    return { ready: false, reason: `This window cannot relaunch into ${u.latest ?? 'the installed build'}${offer.reason ? `: ${offer.reason}` : ''}. Centralu has to be quit and opened again.` }
  }
  const version = relaunch.version ?? u.latest
  return { ready: true, ...(version ? { version } : {}) }
}

export const AgentVersions = z.object({
  installed: z.record(z.string(), z.string().nullable()).default({}),
  autoApply: z.boolean().default(true),
  checkedAt: z.number().nullable().default(null),
  notUpdated: z.record(z.string(), z.string()).default({}),
})
export type AgentVersions = z.infer<typeof AgentVersions>

export const UPDATE_AGENT_CLIS = 'Update agent CLIs automatically'

export const SleepPolicy = z.object({
  afterMinutes: z.number().int().positive().nullable().default(DEFAULT_SLEEP_AFTER_MINUTES),
})
export type SleepPolicy = z.infer<typeof SleepPolicy>
