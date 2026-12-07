import { z } from 'zod'
import { isNewerVersion } from '../semver.js'

/** A check's `error` when the registry did not answer: the host's and the mock platform's one wording */
export const REGISTRY_UNREACHABLE = 'Could not reach the registry — check the network'

/** Where this install stands against the registry, and the host's update: docs/agent-host/lifecycle/updates.md */
export const UpdateStatus = z.object({
  current: z.string(),
  /** Null until a check succeeds, and never "up to date": a check that reached no network is no good news */
  latest: z.string().nullable().default(null),
  /** By the comparison the launcher ships (`isNewerVersion`) */
  newer: z.boolean().default(false),
  /** The host re-checks on its own schedule */
  auto: z.boolean().default(true),
  /** Install, then relaunch once nothing is busy. The host's stored default is on; the wire's is off, for older hosts */
  autoApply: z.boolean().default(false),
  /** The host stops at `restart_required`; an unknown phase reads `updating` (docs/protocol.md §4), showing `error` */
  phase: z
    .enum(['idle', 'checking', 'updating', 'waiting_for_npm', 'restart_required', 'failed'])
    .default('idle')
    .catch('updating'),
  /** A failed check is recorded too, or "Check now" would look like a dead button */
  error: z.string().nullable().default(null),
  checkedAt: z.number().nullable().default(null),
})
export type UpdateStatus = z.infer<typeof UpdateStatus>

/** The desktop shell's answer to "would a relaunch start another build" (#665), the window's `RelaunchPort.check()` */
export const RelaunchCheck = z.object({
  ready: z.boolean(),
  /** For the update line's tooltip */
  reason: z.string().optional(),
  /** When the bundle says */
  version: z.string().optional(),
  /**
   * Applying stops the host and the next one continues from it (#1895): turns go on, terminals and Run commands
   * start again. Without a keeper the window stops it before relaunching; a keeper stops it and exits. Absent where
   * the window cannot tell (Windows, Linux, a browser)
   */
  restartsHost: z.boolean().optional(),
  /** The keeper reports busy (`watchBusy`), so automatic updates wait for idle; absent without it: a press applies */
  idleReported: z.boolean().optional(),
})
export type RelaunchCheck = z.infer<typeof RelaunchCheck>

/** What "Apply now" (#352) offers once the host reports `restart_required`; an agent's request (#665) is judged by the same */
export type ApplyOffer =
  /** "Apply now": relaunching starts the new build, and the keeper holds everything through it */
  | { kind: 'apply' }
  /** "Restart": this platform cannot relaunch into it, and `reason` says why when known */
  | { kind: 'restart'; reason?: string }
  /**
   * This window already runs the installed version; the keeper and host switch left is the desktop build bar's, and
   * "restart" would ask for a relaunch that changes nothing.
   */
  | { kind: 'current' }

/**
 * @param windowVersion the version this window was built from (`APP_VERSION`); the host's
 *   `current` is the host's, which stays the running one until the switch
 * @param relaunch the platform's answer to "would a relaunch start another build", undefined where
 *   the platform cannot relaunch at all, null while it has not answered yet
 */
export function applyOffer(update: UpdateStatus, windowVersion: string, relaunch: RelaunchCheck | null | undefined): ApplyOffer {
  if (update.latest && !isNewerVersion(update.latest, windowVersion)) return { kind: 'current' }
  if (!relaunch?.ready) return { kind: 'restart', ...(relaunch?.reason ? { reason: relaunch.reason } : {}) }
  // The shell's `ready` says only that the bundle on disk differs (#665); it may be older (a restored backup).
  // So only forward, into the version the line names, read from the bundle; `<base>.local.N` orders as a prerelease.
  const disk = relaunch.version
  if (!disk) return { kind: 'restart', reason: 'The app on disk does not say which version it is, so relaunching could start any build.' }
  if (!isNewerVersion(disk, windowVersion)) {
    return { kind: 'restart', reason: `The app on disk is ${disk}, not newer than this window (${windowVersion}); relaunching would not start the update.` }
  }
  if (update.latest && !sameVersion(disk, update.latest)) {
    return { kind: 'restart', reason: `The app on disk is ${disk}, not the installed ${update.latest}; relaunching would start another build.` }
  }
  return { kind: 'apply' }
}

/** Equal by the comparison's own rule: neither is newer (build metadata and a leading `v` do not count) */
function sameVersion(a: string, b: string): boolean {
  return !isNewerVersion(a, b) && !isNewerVersion(b, a)
}

/** An external install has no host `update_status` event; the window knows its own bundle. */
export function installedUpdate(update: UpdateStatus | null, windowVersion: string, relaunch: RelaunchCheck | null | undefined): UpdateStatus | null {
  const disk = waitingOnDisk(update, windowVersion, relaunch)
  if (!disk) return update
  if (update?.phase === 'restart_required' && update.latest === disk.latest) return update
  if (update?.phase === 'updating' || update?.phase === 'waiting_for_npm') return update
  // A release past the one on disk, which the host offers (#2130): installing it replaces the build waiting there
  if (update?.phase === 'idle' && update.newer && update.latest && disk.latest && isNewerVersion(update.latest, disk.latest)) return update
  return disk
}

/**
 * The build on disk newer than this window, as "restart to finish", or null. A later release's failed install keeps
 * its error here (#2130): npm may have it and the copy not, and the error says how to finish.
 */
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

/**
 * Whether a window's "Apply now" could relaunch right now, for an agent's request (#665): the same checks as the button (a
 * relaunch port, an installed build newer than the window, a bundle the shell verified as that build), on the shell's answer
 * read fresh rather than the update line's last poll. `relaunch` is null for a window that cannot relaunch at all. The
 * reasons are written for the agent.
 */
export function applyVerdict(update: UpdateStatus | null, windowVersion: string, relaunch: RelaunchCheck | null): AgentApplyVerdict {
  if (!relaunch) {
    return { ready: false, reason: 'A window that cannot relaunch itself answered (a browser window, or a desktop app whose agent host is not held by the background keeper).' }
  }
  // A release past the build on disk is offered to install; the build on disk can still be applied (#2130)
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

/** Installed agent CLIs, and whether sessions move to a newer one: docs/agent-host/lifecycle/agent-cli-updates.md */
export const AgentVersions = z.object({
  /** By tool name. Null: not installed, or unreadable; a tool absent is not checked yet */
  installed: z.record(z.string(), z.string().nullable()).default({}),
  /** An idle session older than the installed CLI restarts on it and resumes; true is what an older host means */
  autoApply: z.boolean().default(true),
  checkedAt: z.number().nullable().default(null),
})
export type AgentVersions = z.infer<typeof AgentVersions>

/** `AgentVersions.autoApply` by name, as Settings and the Assistant's preferences both call it */
export const MOVE_IDLE_TO_NEW_CLI = 'Move idle sessions to a newly installed agent CLI'

/** docs/agent-host/lifecycle/agent-cli-updates.md "Putting idle sessions to sleep" */
export const SleepPolicy = z.object({
  /** Minutes of quiet before an idle session's process ends; null never */
  afterMinutes: z.number().int().positive().nullable().default(15),
})
export type SleepPolicy = z.infer<typeof SleepPolicy>
