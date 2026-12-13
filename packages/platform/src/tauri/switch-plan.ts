import { isNewerVersion } from '@cc/protocol/client'

export type Build = { commit: string; builtAt?: string; version?: string; bundlePath?: string }

export type RestartPlan = {
  confirm: boolean
  loses: string
}

export const UPDATE_STOP_LOSES =
  'Running turns stop and go on once this build is up, and open terminals and Run commands start again there. ' +
  'A waiting approval or question is asked again.'

export function restartPlan(b: { busy?: boolean; stopsForUpdate?: boolean }): RestartPlan {
  const forUpdate = b.stopsForUpdate === true
  return { confirm: b.busy !== false || !forUpdate, loses: forUpdate ? UPDATE_STOP_LOSES : RESTART_COMPLETELY_LOSES }
}

export function isNewerBuild(a: Build | undefined, b: Build | undefined): boolean {
  if (!a || !b || isDev(a) || isDev(b)) return false
  const va = semverOf(a.version)
  const vb = semverOf(b.version)
  if (!va || !vb) return false
  if (isNewerVersion(va, vb)) return true
  if (isNewerVersion(vb, va)) return false
  const ta = builtAtMs(a.builtAt)
  const tb = builtAtMs(b.builtAt)
  return ta !== null && tb !== null && ta > tb
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z.-]+)?$/

function semverOf(v: string | undefined): string | null {
  const t = v?.trim().replace(/^v/, '')
  if (!t || !SEMVER.test(t)) return null
  return t.replace(/\+.*$/, '')
}

function isDev(b: Build): boolean {
  return b.commit.trim() === 'dev'
}

function builtAtMs(t: string | undefined): number | null {
  const s = t?.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s) * 1000
  const ms = Date.parse(s)
  return Number.isNaN(ms) ? null : ms
}

function forwardOnly(b: {
  app?: Build
  host?: Build
  keeper?: Build
  sameBuild?: boolean
  keeperSameBuild?: boolean
}): boolean {
  if (b.sameBuild === false && !isNewerBuild(b.app, b.host)) return false
  if (b.keeperSameBuild === false && !isNewerBuild(b.app, b.keeper)) return false
  return true
}

export type AutoRestartInput = {
  build: {
    app?: Build
    host?: Build
    keeper?: Build
    busy?: boolean
    stopsForUpdate?: boolean
    sameBuild?: boolean
    keeperSameBuild?: boolean
  }
  autoApply: boolean
  tried: boolean
  dismissed: boolean
}

export function autoRestart(i: AutoRestartInput): boolean {
  const b = i.build
  const behind = b.sameBuild === false || b.keeperSameBuild === false
  return behind && i.autoApply && !i.tried && !i.dismissed && b.busy === false && b.stopsForUpdate === true && forwardOnly(b)
}

export type BuildBar =
  | { kind: 'none' }
  | { kind: 'other'; who: 'host' | 'keeper'; older?: true }
  | { kind: 'shell'; text: string; detail: string }

export type ShellStart = {
  started: boolean
  reason?: string
  message?: string
  notify: boolean
  shellVersion?: number
}

export type BuildBarInput = {
  build: {
    mode: 'keeper' | 'direct' | 'serve'
    app?: Build
    host?: Build
    keeper?: Build
    sameBuild?: boolean
    keeperSameBuild?: boolean
    shell?: ShellStart
  }
  dismissed: boolean
  dismissedShell?: boolean
}

export const COMPLETELY_STOPS = 'Also stops agents, terminals and running commands.'

export const SERVE_COMPLETELY_STOPS =
  'Quit completely stops the host on this computer (centralu serve) with its agents, terminals and running commands, and ends the link a hub has to this computer.'

export const RESTART_COMPLETELY_LOSES =
  `${COMPLETELY_STOPS} Conversations are saved and resume on this build in a moment; waiting ` +
  `approvals have to be asked again.`

export function buildBar(i: BuildBarInput): BuildBar {
  const b = i.build
  if (b.mode !== 'keeper') return { kind: 'none' }
  if ((b.sameBuild === false || b.keeperSameBuild === false) && !i.dismissed) {
    const who = b.sameBuild === false ? 'host' : 'keeper'
    const older = isNewerBuild(who === 'host' ? b.host : b.keeper, b.app)
    return { kind: 'other', who, ...(older ? { older: true as const } : {}) }
  }
  const sh = b.shell
  if (sh && !sh.started && sh.notify && !i.dismissedShell) {
    return { kind: 'shell', text: shellBarText(sh.reason), detail: sh.message ?? '' }
  }
  return { kind: 'none' }
}

export function shellBarText(reason: string | undefined): string {
  const why: Record<string, string> = {
    content: "this build's signed content did not verify",
    'shell-too-old': 'the permission shell is older than this version needs',
    downgrade: 'this version is older than one that already ran here',
    copy: 'the content could not be copied into the data folder',
    'keeper-start': 'the shell could not start the background keeper',
    'keeper-exited': 'the shell could not start the background keeper',
    'keeper-timeout': 'the shell could not start the background keeper',
    install: 'the permission shell could not be installed',
    open: 'macOS did not open the permission shell',
    'no-report': 'the permission shell did not answer',
  }
  const words = (reason && why[reason]) || 'the permission shell did not start it'
  return `Agents started without the permission shell (${words}). They work, but macOS may ask for permissions again after an update.`
}

function shortBuild(b: Build | undefined): string {
  if (!b) return 'unknown'
  return b.version ? `${b.version}, ${b.commit}` : `build ${b.commit}`
}

export function olderBuildText(app: Build | undefined, running: Build | undefined): string {
  return `This window is an older build (${shortBuild(app)}) than the one running (${shortBuild(running)}).`
}
