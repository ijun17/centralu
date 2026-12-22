import { APP_NAME, APP_SLUG, APP_VERSION, errorMessage, isNewerVersion, keepsInstalledCopy, type UpdateStatus } from '@cc/protocol'
import { sleep } from '../timing.js'
import { wellFormedAtLeast, failureLine, OFFLINE_UPDATES_ENV, offlineUpdateMachine, realUpdateMachine, stderrOf, type UpdateMachine } from './updates-machine.js'
import { HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'


const CHECK_INTERVAL_MS = 6 * HOUR_MS

const SCHEDULED_TIMEOUT_MS = 3_000
const FORCED_TIMEOUT_MS = 8_000
const INSTALL_CHECK_MAX_AGE_MS = MINUTE_MS
const STORED_RELEASE_MAX_AGE_MS = HOUR_MS

const AUTO_RETRY_DELAYS_MS = [10 * MINUTE_MS, HOUR_MS, 6 * HOUR_MS]

const NPM_RETRY_DELAY_MS = 30_000
const NPM_RETRY_WINDOW_MS = 10 * 60 * 1000

const UNSTAMPED_VERSION = '0.0.0-dev'

export function installsByItself(build: string | undefined, current: string): boolean {
  return build !== 'dev' && current !== UNSTAMPED_VERSION
}

export function hubUpdatesMachines(f: { build: string; current: string; autoApply: boolean; draining: boolean }): boolean {
  return installsByItself(f.build, f.current) && f.autoApply && !f.draining
}


export type UpdateServiceOptions = {
  current?: string
  build?: string
  now?: () => number
  schedule?: (fn: () => void, ms: number) => () => void
  readAuto?: () => boolean
  writeAuto?: (enabled: boolean) => void
  readAutoApply?: () => boolean
  writeAutoApply?: (enabled: boolean) => void
  wait?: (ms: number) => Promise<void>
  node?: string
}

type UpdateDeps = UpdateMachine & UpdateServiceOptions

export class UpdateService {
  private status: UpdateStatus
  private stopped = false
  private installing = false
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly deps: Required<UpdateDeps>
  private inFlight: Promise<UpdateStatus> | null = null
  private retry: { version: string; failures: number; at: number } | null = null
  private retryTimer: (() => void) | null = null
  private following: Promise<void> | null = null
  private installed: { version: string; error: string | null } | null = null
  private applying: Promise<UpdateStatus> | null = null

  constructor(
    private publish: (status: UpdateStatus) => void,
    deps: UpdateDeps,
  ) {
    this.deps = {
      current: deps.current ?? APP_VERSION,
      build: deps.build ?? '',
      fetchLatest: deps.fetchLatest,
      run: deps.run,
      installedCopy: deps.installedCopy,
      installedCopyVersion: deps.installedCopyVersion,
      now: deps.now ?? Date.now,
      schedule:
        deps.schedule ??
        ((fn, ms) => {
          const t = setTimeout(fn, ms)
          t.unref?.()
          return () => clearTimeout(t)
        }),
      readAuto: deps.readAuto ?? (() => true),
      writeAuto: deps.writeAuto ?? (() => {}),
      readAutoApply: deps.readAutoApply ?? (() => false),
      writeAutoApply: deps.writeAutoApply ?? (() => {}),
      wait: deps.wait ?? sleep,
      globalPackage: deps.globalPackage,
      node: deps.node ?? process.execPath,
    }
    this.status = {
      current: this.deps.current,
      latest: null,
      newer: false,
      auto: this.deps.readAuto(),
      autoApply: this.deps.readAutoApply(),
      phase: 'idle',
      error: null,
      checkedAt: null,
    }
  }

  current(): UpdateStatus {
    return { ...this.status }
  }

  start(): void {
    this.stopped = false
    if (!this.status.auto) return
    void this.check(false)
    this.startTimer()
  }

  stop(): void {
    this.stopped = true
    this.stopTimer()
    this.cancelRetry()
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private startTimer(): void {
    this.stopTimer()
    this.timer = setInterval(() => void this.check(false), CHECK_INTERVAL_MS)
    this.timer.unref?.()
  }

  async setAuto(enabled: boolean): Promise<UpdateStatus> {
    if (this.status.auto === enabled) return this.current()
    this.status = { ...this.status, auto: enabled }
    this.deps.writeAuto(enabled)
    if (!enabled) {
      this.stopTimer()
      this.emit()
      return this.current()
    }
    this.startTimer()
    return this.check(true)
  }

  setAutoApply(enabled: boolean): UpdateStatus {
    if (this.status.autoApply === enabled) return this.current()
    this.status = { ...this.status, autoApply: enabled }
    this.deps.writeAutoApply(enabled)
    this.emit()
    if (enabled) this.installIfAutomatic()
    else this.cancelRetry()
    return this.current()
  }

  private installIfAutomatic(): void {
    if (!this.status.autoApply || !this.status.newer || !this.status.latest) return
    if (!installsByItself(this.deps.build, this.deps.current)) return
    if (this.status.phase === 'idle') {
      void this.apply()
      return
    }
    if (this.status.phase !== 'failed') return
    if (this.retryDue()) void this.apply()
    else if (!this.retryTimer) this.scheduleRetry()
  }

  private retryDue(): boolean {
    if (!this.retry || this.retry.version !== this.status.latest) return true
    return this.deps.now() - this.retry.at >= retryDelay(this.retry.failures)
  }

  private scheduleRetry(): void {
    this.cancelRetry()
    if (this.stopped || !this.retry || !this.status.autoApply || this.status.phase !== 'failed') return
    const delay = Math.max(0, retryDelay(this.retry.failures) - (this.deps.now() - this.retry.at))
    this.retryTimer = this.deps.schedule(() => {
      this.retryTimer = null
      if (this.stopped || !this.status.autoApply || this.status.phase !== 'failed' || !this.status.newer || !this.status.latest) return
      if (!installsByItself(this.deps.build, this.deps.current)) return
      void this.apply()
    }, delay)
  }

  private cancelRetry(): void {
    this.retryTimer?.()
    this.retryTimer = null
  }

  async check(force: boolean): Promise<UpdateStatus> {
    if (this.stopped) return this.current()
    if (this.installing) return this.withInstallTarget(this.current())
    if (this.inFlight) return this.withInstallTarget(await this.inFlight)
    if (!force && !this.status.auto) return this.current()
    if (!force && this.status.checkedAt !== null && !this.isDue()) return this.current()
    if (this.status.phase === 'updating' || this.status.phase === 'waiting_for_npm') return this.current()

    const kept = this.status.phase === 'failed' || this.status.phase === 'restart_required' ? { phase: this.status.phase, error: this.status.error } : null
    if (!kept) this.status = { ...this.status, phase: 'checking' }
    this.emit()
    this.inFlight = this.runCheck(force, kept)
    let found: UpdateStatus
    try {
      found = await this.inFlight
    } finally {
      this.inFlight = null
    }
    return this.withInstallTarget(found)
  }

  private withInstallTarget(found: UpdateStatus): Promise<UpdateStatus> {
    const applying = this.applying
    return this.installing && applying ? applying.then(() => this.current()) : Promise.resolve(found)
  }

  private async runCheck(force: boolean, kept: Pick<UpdateStatus, 'phase' | 'error'> | null): Promise<UpdateStatus> {
    const res = await this.deps.fetchLatest(force ? FORCED_TIMEOUT_MS : SCHEDULED_TIMEOUT_MS)
    if (this.stopped || this.installing) return this.current()
    if (!res.ok) {
      this.status = { ...this.status, phase: kept ? kept.phase : 'idle', error: kept ? kept.error : res.reason }
      this.emit()
      return this.current()
    }
    const latest = res.version
    if (!this.passesInstalled(latest)) {
      this.status = kept?.phase === 'failed' ? { ...this.status, phase: 'failed', error: kept.error } : { ...this.waitingStatus(), checkedAt: this.deps.now() }
      this.emit()
      return this.current()
    }
    const failed = this.retry?.version
    const failure = kept?.phase === 'failed' && !(failed && isNewerVersion(latest, failed)) ? kept : null
    this.status = {
      ...this.status,
      latest,
      newer: isNewerVersion(latest, this.status.current),
      phase: failure ? 'failed' : 'idle',
      error: failure?.error ?? null,
      checkedAt: this.deps.now(),
    }
    this.emit()
    this.installIfAutomatic()
    return this.current()
  }

  apply(): Promise<UpdateStatus> {
    if (this.stopped) return Promise.resolve(this.current())
    if (this.installing) return this.applying ? this.applying.then(() => this.current()) : Promise.resolve(this.current())
    this.installing = true
    this.cancelRetry()
    const known = this.status.newer && this.status.latest && this.passesInstalled(this.status.latest) ? this.status.latest : null
    this.status = { ...this.status, phase: known ? 'updating' : 'checking', error: null }
    this.emit()
    this.applying = new Promise((settled) => void this.runApply(known, settled))
    return this.applying
  }

  private async runApply(known: string | null, settled: (status: UpdateStatus) => void): Promise<void> {
    let version = known
    let packageInstalled = false
    let answered = false
    const answer = () => {
      if (answered) return
      answered = true
      settled(this.current())
    }
    const copy = this.deps.installedCopy()
    try {
      await this.inFlight
      await this.following
      if (this.stopped) return
      const age = this.status.checkedAt === null ? Infinity : this.deps.now() - this.status.checkedAt
      if (version === null || age < 0 || age >= INSTALL_CHECK_MAX_AGE_MS) {
        const fresh = await this.deps.fetchLatest(FORCED_TIMEOUT_MS)
        if (this.stopped) return
        if (fresh.ok) {
          const now = this.deps.now()
          const storedAge = this.status.checkedAt === null ? Infinity : now - this.status.checkedAt
          const keepStored = version !== null && storedAge >= 0 && storedAge < STORED_RELEASE_MAX_AGE_MS && isNewerVersion(version, fresh.version)
          const target: string = keepStored && version !== null ? version : fresh.version
          version = target
          this.status = { ...this.status, latest: target, newer: isNewerVersion(target, this.status.current), checkedAt: keepStored ? this.status.checkedAt : now }
          if (!this.passesInstalled(target)) {
            this.status = { ...this.waitingStatus(), checkedAt: this.status.checkedAt }
            return
          }
          if (!this.status.newer) {
            this.status = { ...this.status, phase: 'idle', error: null }
            return
          }
        } else if (version === null) {
          const notice = this.installed?.error
          this.status = this.installed ? { ...this.waitingStatus(), error: notice ? `${fresh.reason}. ${notice}` : fresh.reason } : { ...this.status, phase: 'idle', error: fresh.reason }
          return
        } else {
          this.status = { ...this.status, error: `Could not refresh latest (${fresh.reason}); using previously checked ${version}.` }
        }
      }
      if (version === null) return
      this.status = { ...this.status, phase: 'updating' }
      this.emit()
      answer()
      await this.installPackage(version)
      if (this.stopped) return
      packageInstalled = true
      if (copy) {
        const copyVersion = this.deps.installedCopyVersion(copy)
        if (keepsInstalledCopy(version, copyVersion)) {
          const notice = `The local build ${copyVersion} at ${copy} is newer than ${version} and was kept.`
          this.status = { ...this.status, error: this.status.error ? `${this.status.error} ${notice}` : notice }
        } else {
          await this.installCopy()
        }
      }
      if (this.stopped) return
      this.status = { ...this.status, phase: 'restart_required' }
      this.installed = { version, error: this.status.error }
      this.retry = null
    } catch (e) {
      if (this.stopped) return
      console.error(`[updates] install failed: ${failureLine(e)}`)
      const reason = errorMessage(e)
      const error = packageInstalled
        ? `npm installed ${version}, but the copy at ${copy} was not replaced (${reason}). Quit ${APP_NAME}, then run "${APP_SLUG} install" in a terminal.`
        : reason
      this.status = { ...this.status, phase: 'failed', error }
      const target = version ?? this.status.latest ?? ''
      this.retry = { version: target, failures: this.retry?.version === target ? this.retry.failures + 1 : 1, at: this.deps.now() }
    } finally {
      this.installing = false
      this.applying = null
      if (!this.stopped) {
        this.emit()
        if (this.status.phase === 'failed') this.installIfAutomatic()
      }
      answer()
    }
  }

  followHost(): Promise<void> {
    if (this.stopped || this.installing || this.following) return this.following ?? Promise.resolve()
    const copy = this.deps.installedCopy()
    if (!copy) return Promise.resolve()
    const was = this.deps.installedCopyVersion(copy)
    const to = this.deps.current
    if (wellFormedAtLeast(was, to)) return Promise.resolve()
    this.following = this.runFollow(copy, was, to).finally(() => {
      this.following = null
    })
    return this.following
  }

  private async runFollow(copy: string, was: string | null, to: string): Promise<void> {
    try {
      const global = await this.deps.globalPackage()
      if (!wellFormedAtLeast(global?.version ?? null, to)) await this.installGlobal(to)
      else if (global?.version && global.platform && global.platform.version !== global.version) await this.installGlobal(global.version)
      if (this.stopped) return
      await this.installCopy()
      console.error(`[updates] the installed copy at ${copy} was refreshed from the npm package at ${global?.version && wellFormedAtLeast(global.version, to) ? global.version : to} (it held ${was ?? 'an unreadable version'}; this host is ${to})`)
    } catch (e) {
      console.error(`[updates] could not bring the installed copy at ${copy} to ${to}: ${failureLine(e)}; tried again at the next host start`)
    }
  }

  private async installCopy(): Promise<void> {
    if (this.stopped) return
    const global = await this.deps.globalPackage()
    if (!global) throw new Error(`\`npm root -g\` did not lead to the ${APP_SLUG} launcher`)
    if (this.stopped) return
    await this.deps.run(this.deps.node, [global.launcher, 'install'])
  }

  private async installPackage(version: string): Promise<void> {
    const started = this.deps.now()
    const notice = this.status.error
    for (;;) {
      if (this.stopped) return
      try {
        await this.installGlobal(version)
        return
      } catch (err) {
        if (this.stopped) return
        if (!(err instanceof PlatformPackageMissing) && !npmHasNotServedVersion(err, version)) throw err
        if (this.deps.now() - started >= NPM_RETRY_WINDOW_MS) throw Object.assign(new Error(`npm did not serve ${version} within ${NPM_RETRY_WINDOW_MS / 60_000} minutes: ${errorMessage(err)}`), err)
        this.status = { ...this.status, phase: 'waiting_for_npm', error: `Waiting for npm to serve ${version}${notice ? `. ${notice}` : ''}` }
        this.emit()
        await this.deps.wait(NPM_RETRY_DELAY_MS)
        if (this.stopped) return
        this.status = { ...this.status, phase: 'updating', error: notice }
        this.emit()
      }
    }
  }

  private async installGlobal(version: string): Promise<void> {
    await this.deps.run('npm', ['i', '-g', '--prefer-online', `${APP_SLUG}@${version}`])
    if (this.stopped) return
    const platform = (await this.deps.globalPackage())?.platform
    if (platform && platform.version !== version) throw new PlatformPackageMissing(`npm installed ${APP_SLUG} ${version} without ${platform.name}@${version}`)
  }

  private passesInstalled(version: string): boolean {
    return !this.installed || isNewerVersion(version, this.installed.version)
  }

  private waitingStatus(): UpdateStatus {
    const w = this.installed
    if (!w) return this.current()
    return { ...this.status, phase: 'restart_required', latest: w.version, newer: isNewerVersion(w.version, this.status.current), error: w.error }
  }

  private isDue(): boolean {
    return this.deps.now() - (this.status.checkedAt ?? 0) >= CHECK_INTERVAL_MS
  }

  private emit(): void {
    this.publish(this.current())
  }
}

export function hostUpdateService(publish: (status: UpdateStatus) => void, env: Record<string, string | undefined>, options: UpdateServiceOptions = {}): UpdateService {
  return new UpdateService(publish, { ...options, ...(env[OFFLINE_UPDATES_ENV] === '1' ? offlineUpdateMachine : realUpdateMachine) })
}

class PlatformPackageMissing extends Error {}

function npmHasNotServedVersion(err: unknown, version: string): boolean {
  const tarball = `/${APP_SLUG}/-/${APP_SLUG}-${version}.tgz`.replace(/[.+]/g, '\\$&')
  return /\bETARGET\b|\bnotarget\b/i.test(errorMessage(err)) || new RegExp(`\\b404 Not Found - GET \\S+${tarball}(?!\\S)`, 'i').test(stderrOf(err))
}

function retryDelay(failures: number): number {
  return AUTO_RETRY_DELAYS_MS[Math.min(Math.max(failures, 1), AUTO_RETRY_DELAYS_MS.length) - 1] ?? CHECK_INTERVAL_MS
}
