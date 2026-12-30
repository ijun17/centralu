import { createListeners } from '@cc/common'
import { errorMessage, setupOfDetection, type ToolDescriptor, type ToolName, type ToolSetup, type ToolSignInWay } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { realOs } from '../../os/real.js'
import type { DetectResult, ToolSetupControl } from '../contract.js'
import { SetupFailure } from './setup-failure.js'
import { SETUP_STOP_MS, SetupRun } from './setup-run.js'
import { howToInstall } from './tool-process.js'

export type SignInHow = { signal: AbortSignal; show: (waiting: NonNullable<ToolSetup['waiting']>) => void; key?: string }

export type SignInRunner = (way: string, how: SignInHow) => Promise<void>

const LIMIT_MS: Record<ToolSignInWay['needs'], number> = { browser: 330_000, code: 15 * 60_000, key: 60_000 }

export function signInFileStamp(path: string): string | undefined {
  const stat = realOs().files.statSync(path, { throwIfNoEntry: false })
  return stat ? String(stat.mtimeMs) : undefined
}

export class ToolSignIn implements ToolSetupControl {
  private found: ToolSetup = setupOfDetection(true, false)
  private stamp: string | undefined = undefined
  private failedAt: string | undefined = undefined
  private way: ToolSignInWay | null = null
  private waiting: ToolSetup['waiting'] = undefined
  private readonly run: SetupRun
  private readonly listeners: ReturnType<typeof createListeners<ToolSetup>>

  constructor(private readonly deps: { label: string; ways: readonly ToolSignInWay[]; run: SignInRunner; limitMs?: Partial<typeof LIMIT_MS>; stopMs?: number }) {
    const { label } = deps
    this.listeners = createListeners<ToolSetup>((e) => console.error(`[${label}] a setup listener failed: ${errorMessage(e)}`))
    this.run = new SetupRun('sign-in', {
      changed: () => {
        if (this.run.on && this.way?.needs === 'key') return
        this.listeners.emit(this.current())
      },
      ended: (why) => {
        this.failedAt = this.stamp
        console.error(`[${label}] sign-in ended: ${why.reason}`)
      },
      stopMs: deps.stopMs ?? SETUP_STOP_MS,
    })
  }

  detected(found: ToolSetup, stamp?: string): ToolSetup {
    this.found = found
    this.stamp = stamp
    if (found.state === 'ready' && (stamp === undefined || stamp !== this.failedAt)) this.run.failure = undefined
    return this.current()
  }

  installed(tool: ToolName, version: string, loggedIn: boolean, signInStamp?: string): DetectResult {
    const setup = this.detected(setupOfDetection(true, loggedIn), signInStamp)
    return { tool, installed: true, loggedIn, detail: loggedIn ? version : `${version} · login required`, setup, ...(signInStamp === undefined ? {} : { signInStamp }) }
  }

  missing(tool: ToolDescriptor, why = howToInstall(tool)): DetectResult {
    return { tool: tool.name, installed: false, loggedIn: false, detail: why, setup: this.detected(setupOfDetection(false, false)) }
  }

  current(): ToolSetup {
    if (this.found.state === 'not_installed') return this.found
    const base = { ...this.found, ways: [...this.deps.ways] }
    if (this.run.on && this.way?.needs !== 'key') return { ...base, state: 'signing_in', ...(this.waiting ? { waiting: this.waiting } : {}) }
    return this.run.failure ? { ...base, failure: this.run.failure } : base
  }

  signInRuns(): boolean {
    return this.run.on
  }

  onChange(listener: (setup: ToolSetup) => void): () => void {
    return this.listeners.add(listener)
  }

  signIn(way?: string): ToolSetup {
    const picked = this.deps.ways.find((w) => w.id === way)
    if (!picked || picked.needs === 'key') throw rpcError(`${this.deps.label} has no such way to sign in from Centralu`, 'refused')
    void this.start(picked)
    return this.current()
  }

  async signInWithKey(key: string): Promise<ToolSetup> {
    const picked = this.deps.ways.find((w) => w.needs === 'key')
    if (!picked) throw rpcError(`${this.deps.label} takes no API key from Centralu`, 'refused')
    if (this.run.on) throw rpcError(`${this.deps.label} is already being signed in`, 'refused')
    await this.start(picked, key)
    return this.current()
  }

  async cancelSignIn(): Promise<ToolSetup> {
    await this.run.stop()
    return this.current()
  }

  private start(way: ToolSignInWay, key?: string): Promise<void> {
    if (this.run.on) return Promise.resolve()
    this.way = way
    this.waiting = undefined
    return this.run.start(async (signal) => {
      const show = (waiting: NonNullable<ToolSetup['waiting']>) => {
        if (signal.aborted) return
        this.waiting = waiting
        this.listeners.emit(this.current())
      }
      try {
        await this.deps.run(way.id, { signal, show, ...(key === undefined ? {} : { key }) })
      } catch (err) {
        throw failureOf(err, key)
      }
    }, this.deps.limitMs?.[way.needs] ?? LIMIT_MS[way.needs])
  }
}

function failureOf(err: unknown, key: string | undefined): SetupFailure {
  if (err instanceof SetupFailure) return err
  const said = key ? errorMessage(err).replaceAll(key, '(key)') : errorMessage(err)
  return new SetupFailure('failed', scrubbed(said).slice(0, 300))
}

export function scrubbed(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '(address)').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '(email)')
}

export function httpsPage(raw: string, onHost: (host: string) => boolean): URL | null {
  if (!URL.canParse(raw.trim())) return null
  const url = new URL(raw.trim())
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '' && onHost(url.hostname) ? url : null
}
