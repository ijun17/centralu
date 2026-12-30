import { setupOfDetection, type NormalizedEvent, type ToolName, type ToolSetup, type ToolSetupState } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from './adapters/contract.js'

export const setupOf = (d: Pick<DetectResult, 'installed' | 'loggedIn' | 'setup'>): ToolSetup => d.setup ?? setupOfDetection(d.installed, d.loggedIn)

export type Redetect = (tool: ToolName) => Promise<{ label: string; setup: ToolSetup; signInStamp?: string } | null>

export type RefusedBy = 'turn' | 'usage'

export type SignInLost = (tool: ToolName, by: RefusedBy, since: number) => void

export class ToolSignIns {
  private readonly terminal = new Map<ToolName, ToolSetup>()
  private readonly told = new Map<ToolName, ToolSetupState>()
  private readonly out = new Set<ToolName>()
  private readonly stamps = new Map<ToolName, string | undefined>()
  private readonly refused = new Map<ToolName, { stamp: string | undefined; ofOneProvider?: boolean }>()
  private readonly checking = new Map<ToolName, number>()
  private readonly noticed = new Map<ToolName, string | undefined>()
  private closed = false

  constructor(
    private readonly emit: (e: NormalizedEvent) => void,
    private readonly toolOf: (sessionId: string) => ToolName | undefined,
    private readonly redetect: Redetect,
    private readonly lost: SignInLost = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  close(): void {
    this.closed = true
  }

  private async read(tool: ToolName): ReturnType<Redetect> {
    return this.closed ? null : this.redetect(tool).catch(() => null)
  }

  readonly observe = (e: NormalizedEvent): void => {
    if (e.type === 'turn_complete') {
      const ran = e.sessionId ? this.toolOf(e.sessionId) : undefined
      if (ran) this.worked(ran)
      return
    }
    if (e.type !== 'error' || e.error.code !== 'not_logged_in' || !e.sessionId) return
    const tool = this.toolOf(e.sessionId)
    if (tool) this.refusedBy(tool, 'turn')
  }

  usageRead(tool: ToolName, outcome: 'read' | 'refused' | 'failed'): void {
    if (outcome === 'read') this.worked(tool)
    else if (outcome === 'refused') this.refusedBy(tool, 'usage')
  }

  detected(tool: ToolName, found: ToolSetup, signInStamp?: string): ToolSetup {
    this.stamps.set(tool, signInStamp)
    const setup = this.shown(tool, found, signInStamp)
    if (setup.state === 'signed_out') this.out.add(tool)
    else if (setup.state === 'ready') this.out.delete(tool)
    if (setup.signIn === 'terminal') this.terminal.set(tool, setup)
    else this.terminal.delete(tool)
    if (this.told.has(tool)) this.tell(tool, setup)
    return setup
  }

  changed(tool: ToolName, setup: ToolSetup): void {
    if (setup.signIn !== 'terminal') return this.emit({ type: 'tool_setup', tool, setup })
    if (setup.state === 'signing_in') {
      this.terminal.set(tool, setup)
      this.told.set(tool, setup.state)
      return this.emit({ type: 'tool_setup', tool, setup })
    }
    if (!this.told.has(tool)) this.told.set(tool, 'signed_out')
    void this.settled(tool).then((now) => {
      if (!now) this.tell(tool, setup)
    })
  }

  async settled(tool: ToolName): Promise<ToolSetup | null> {
    const now = await this.read(tool)
    return now && this.detected(tool, now.setup, now.signInStamp)
  }

  async signedInAgain(tool: ToolName): Promise<boolean> {
    return (await this.settled(tool))?.state === 'ready' && !this.refused.has(tool)
  }

  async signedOut(sessionId: string): Promise<string | null> {
    const tool = this.toolOf(sessionId)
    if (!tool || !this.out.has(tool)) return null
    const now = await this.read(tool)
    if (!now) return null
    const setup = this.detected(tool, now.setup, now.signInStamp)
    return setup.state === 'signed_out' ? now.label : null
  }

  private shown(tool: ToolName, found: ToolSetup, signInStamp: string | undefined): ToolSetup {
    const refusal = this.refused.get(tool)
    if (!refusal || found.state !== 'ready') return found
    if (signInStamp === undefined || signInStamp !== refusal.stamp) {
      this.refused.delete(tool)
      return found
    }
    return found.signIn === 'none' ? found : { ...found, state: 'signed_out' }
  }

  private worked(tool: ToolName): void {
    if (this.refused.get(tool)?.ofOneProvider) return
    this.out.delete(tool)
    this.checking.delete(tool)
    this.noticed.delete(tool)
    if (!this.refused.delete(tool)) return
    this.tellTerminal(tool, 'ready')
  }

  private refusedBy(tool: ToolName, by: RefusedBy): void {
    const first = !this.out.has(tool) && !this.refused.has(tool)
    this.out.add(tool)
    this.refused.set(tool, { ...this.refused.get(tool), stamp: this.stamps.get(tool) })
    this.tellTerminal(tool, 'signed_out')
    if (first) void this.confirmLost(tool, by, this.now())
  }

  private async confirmLost(tool: ToolName, by: RefusedBy, since: number): Promise<void> {
    this.checking.set(tool, since)
    const now = await this.read(tool)
    if (this.checking.get(tool) !== since) return
    this.checking.delete(tool)
    if (!now) return
    this.stamps.set(tool, now.signInStamp)
    this.refused.set(tool, { stamp: now.signInStamp, ofOneProvider: now.setup.signIn === 'none' })
    if (now.setup.state !== 'ready') return
    if (this.noticed.has(tool) && this.noticed.get(tool) === now.signInStamp) return
    this.noticed.set(tool, now.signInStamp)
    this.lost(tool, by, since)
  }

  private tellTerminal(tool: ToolName, state: 'ready' | 'signed_out'): void {
    const last = this.terminal.get(tool)
    if (!last || last.state === 'signing_in') return
    const { failure: _failure, ...kept } = last
    this.tell(tool, { ...kept, state })
  }

  private tell(tool: ToolName, setup: ToolSetup): void {
    if (this.told.get(tool) === setup.state) return
    this.told.set(tool, setup.state)
    this.emit({ type: 'tool_setup', tool, setup })
  }
}

export const signInsRunning = (adapters: ReadonlyMap<ToolName, Pick<AgentAdapter, 'setup'>>): number =>
  [...adapters.values()].filter((a) => a.setup?.signInRuns()).length

export async function stopSignIns(adapters: ReadonlyMap<ToolName, Pick<AgentAdapter, 'setup'>>): Promise<void> {
  await Promise.all([...adapters.values()].map(async (a) => a.setup?.cancelSignIn()))
}
