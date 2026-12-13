import { createListeners } from '@cc/common'
import { errorMessage, isNewerVersion, type ToolSetup } from '@cc/protocol'
import type { ToolSetupControl } from '../contract.js'
import { agyHomeWithVersion, hasSignIn, installAgy, isInstalled, removeLeftovers, type AgyHome, type InstallIo } from './agent-files.js'
import { InstallFailure } from './failure.js'
import { AGY_RELEASE, fetchLatestAgyRelease, type AgyArchive, type AgyPlatformKey, type AgyRegistryRelease } from './release.js'
import { runSignIn, type SignInDeps, type SignInResult } from './sign-in.js'

type Running<T> = { abort: AbortController; done: Promise<T> }

export type AgySetupDeps = {
  home: AgyHome
  archive: AgyArchive | null
  version: string
  platformKey?: AgyPlatformKey | null
  autoUpdate?: boolean
  fetchRelease?: () => Promise<AgyRegistryRelease | null>
  onVersionUpdated?: (v: { version: string; archive: AgyArchive; home: AgyHome }) => void
  appFound?: () => boolean
  installIo?: InstallIo
  signIn?: SignInDeps
  runSignIn?: (signal: AbortSignal) => Promise<SignInResult>
  runInstall?: (signal: AbortSignal, progress: (p: { received: number; total: number | null }) => void) => Promise<void>
}

export class AgySetup implements ToolSetupControl {
  private currentHome: AgyHome
  private currentArchive: AgyArchive | null
  private currentVersion: string
  private installing: Running<void> | null = null
  private signingIn: Running<void> | null = null
  private checking: Promise<boolean> | null = null
  private progress: { received: number; total: number | null } | null = null
  private failure: ToolSetup['failure'] = undefined
  private plan: ToolSetup['plan'] = undefined
  private signedOutSeen = false
  private readonly listeners = createListeners<ToolSetup>((e) => console.error(`[Antigravity] a setup listener failed: ${errorMessage(e)}`))

  private readonly tidied: Promise<void>

  constructor(private readonly deps: AgySetupDeps) {
    this.currentHome = deps.home
    this.currentArchive = deps.archive
    this.currentVersion = deps.version
    this.tidied = removeLeftovers(this.currentHome).catch(() => {})
  }

  get version(): string {
    return this.currentVersion
  }

  get archive(): AgyArchive | null {
    return this.currentArchive
  }

  get home(): AgyHome {
    return this.currentHome
  }

  checkUpdate(): Promise<boolean> {
    if (this.deps.autoUpdate === false || !this.deps.platformKey) return Promise.resolve(false)
    if (!this.installed() || this.installing || this.signingIn) return Promise.resolve(false)
    if (this.checking) return this.checking
    const run = this.runCheckUpdate().finally(() => {
      if (this.checking === run) this.checking = null
    })
    this.checking = run
    return run
  }

  private async runCheckUpdate(): Promise<boolean> {
    const platformKey = this.deps.platformKey
    if (!platformKey) return false
    try {
      await this.tidied
      if (!this.installed() || this.installing || this.signingIn) return false
      const fetchRelease = this.deps.fetchRelease ?? fetchLatestAgyRelease
      const release = (await fetchRelease()) ?? AGY_RELEASE
      const newArchive = release?.archives[platformKey]
      if (!release || !newArchive) return false
      const newVersion = release.version
      if (!isNewerVersion(newVersion, this.currentVersion)) return false
      const newHome = agyHomeWithVersion(this.currentHome, newVersion)
      if (!isInstalled(newHome, newArchive)) {
        if (this.installing || this.signingIn) return false
        const run =
          this.deps.runInstall ??
          ((signal, onProgress) =>
            installAgy(newHome, newArchive, newVersion, {
              signal,
              onProgress,
              pruneOldVersions: false,
              ...(this.deps.installIo ? { io: this.deps.installIo } : {}),
            }))
        const abort = new AbortController()
        await run(abort.signal, () => {})
      }
      if (!this.installing && !this.signingIn && isInstalled(newHome, newArchive)) {
        this.currentVersion = newVersion
        this.currentArchive = newArchive
        this.currentHome = newHome
        this.deps.onVersionUpdated?.({ version: newVersion, archive: newArchive, home: newHome })
        this.changed()
        return true
      }
    } catch (e) {
      console.error(`[Antigravity] auto-update check failed: ${errorMessage(e)}`)
    }
    return false
  }

  whenTidy(): Promise<void> {
    return this.tidied
  }

  installed(): boolean {
    return this.currentArchive !== null && isInstalled(this.currentHome, this.currentArchive)
  }

  private appFound(): boolean {
    return this.deps.appFound?.() ?? false
  }

  signedIn(): boolean {
    return this.installed() && !this.signedOutSeen && hasSignIn(this.currentHome)
  }

  current(): ToolSetup {
    const base = { install: 'centralu', signIn: 'centralu' } as const
    const failure = this.failure ? { failure: this.failure } : {}
    if (this.currentArchive === null) {
      return { ...base, state: 'not_installed', failure: { reason: 'unsupported_platform', message: 'Google ships no Antigravity agent for this system' } }
    }
    if (this.installing) return { ...base, state: 'installing', ...(this.progress ? { progress: this.progress } : {}) }
    if (!this.installed()) return { ...base, state: 'not_installed', ...failure, ...(this.appFound() ? { appFound: true } : {}) }
    if (this.signingIn) return { ...base, state: 'signing_in' }
    if (!this.signedIn()) return { ...base, state: 'signed_out', ...failure }
    return { ...base, state: 'ready', ...(this.plan ? { plan: this.plan } : {}) }
  }

  onChange(listener: (setup: ToolSetup) => void): () => void {
    return this.listeners.add(listener)
  }

  private changed(): void {
    this.listeners.emit(this.current())
  }

  install(): ToolSetup {
    const home = this.currentHome
    const archive = this.currentArchive
    const version = this.currentVersion
    if (this.installing || !archive || this.installed()) return this.current()
    const abort = new AbortController()
    this.failure = undefined
    this.progress = { received: 0, total: null }
    const run =
      this.deps.runInstall ??
      ((signal, onProgress) =>
        installAgy(home, archive, version, { signal, onProgress, ...(this.deps.installIo ? { io: this.deps.installIo } : {}) }))
    const done = this.tidied
      .then(() =>
        run(abort.signal, (p) => {
          this.progress = p
          this.changed()
        }),
      )
      .then(
      () => {},
      (err: unknown) => {
        this.failure = failureOf(err, 'install')
        console.error(`[Antigravity] install ended: ${this.failure.reason}: ${this.failure.message}`)
      },
    )
    this.installing = { abort, done }
    void done.finally(() => {
      if (this.installing?.done === done) this.installing = null
      this.progress = null
      this.changed()
    })
    this.changed()
    return this.current()
  }

  async cancelInstall(): Promise<ToolSetup> {
    const running = this.installing
    if (running) {
      running.abort.abort()
      await running.done
    }
    return this.current()
  }

  signIn(): ToolSetup {
    const home = this.currentHome
    const archive = this.currentArchive
    if (this.signingIn || !archive || !this.installed()) return this.current()
    const abort = new AbortController()
    this.failure = undefined
    const run = this.deps.runSignIn ?? ((signal) => runSignIn(home, archive, signal, this.deps.signIn ?? {}))
    const done = this.tidied.then(() => run(abort.signal)).then(
      (result) => {
        this.signedOutSeen = false
        this.plan = result.plan ?? undefined
        if (!hasSignIn(home)) this.failure = { reason: 'failed', message: 'Antigravity answered the sign-in but kept no account' }
      },
      (err: unknown) => {
        this.failure = failureOf(err, 'sign-in')
        console.error(`[Antigravity] sign-in ended: ${this.failure.reason}`)
      },
    )
    this.signingIn = { abort, done }
    void done.finally(() => {
      if (this.signingIn?.done === done) this.signingIn = null
      this.changed()
    })
    this.changed()
    return this.current()
  }

  async cancelSignIn(): Promise<ToolSetup> {
    const running = this.signingIn
    if (running) {
      running.abort.abort()
      await running.done
    }
    return this.current()
  }

  noteSignedOut(): void {
    if (this.signedOutSeen) return
    this.signedOutSeen = true
    this.plan = undefined
    this.changed()
  }
}

function failureOf(err: unknown, what: 'install' | 'sign-in'): NonNullable<ToolSetup['failure']> {
  if (err instanceof InstallFailure) return { reason: err.reason, message: err.message, ...(err.verifyUri ? { verifyUri: err.verifyUri } : {}) }
  return { reason: 'failed', message: `The ${what} failed: ${err instanceof Error ? err.message : String(err)}` }
}
