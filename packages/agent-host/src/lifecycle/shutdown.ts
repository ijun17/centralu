import { STOPS_SETTLE_MS } from '../os/stop-bounds.js'
import { both, runSteps, type Step } from './steps.js'

export type HostParts = {
  handOverViews: () => void
  recordEnded: () => void
  terminals: { disposeAll(): void }
  commands: { disposeAll(): void }
  updates: { stop(): void }
  agentVersions: { stop(): void }
  sleeper: { stop(): void }
  compaction: { stop(): void }
  mailDelivery: { stop(): void }
  stopActivity: () => void
  stops: { settled(boundMs: number): Promise<void> }
  git: { stopAll(): Promise<void> }
  links: { stop(): Promise<void> }
  apps: { dispose(): Promise<void> }
  sessions: { disposeAll(): Promise<void> }
  signIns: { stop(): Promise<void> }
  appChanges: { dispose(): void }
  themes: { close(): void }
  reports: { close(): void }
  inlineViews: { dispose(): void }
  views: { dispose(): Promise<void> }
  server: { close(): Promise<void> }
  searches: { stop(): Promise<void> }
  store: { close(): void }
}

export function stopPlan(p: HostParts): Step[] {
  const began = Date.now()
  const steps: Step[] = []
  steps.push({ name: 'handing the open mini app views over', run: p.handOverViews })
  steps.push({ name: 'listing the terminals and commands an update ends', run: p.recordEnded })
  steps.push(
    { name: 'ending the terminals', run: () => p.terminals.disposeAll() },
    { name: 'ending the commands', run: () => p.commands.disposeAll() },
  )
  steps.push(
    { name: 'the update check', run: () => p.updates.stop() },
    { name: 'the agent CLI check', run: () => p.agentVersions.stop() },
    { name: 'putting idle sessions to sleep', run: () => p.sleeper.stop() },
    { name: 'compacting idle sessions', run: () => p.compaction.stop() },
    { name: 'the mailbox’s delivery', run: () => p.mailDelivery.stop() },
    { name: 'the activity report', run: () => p.stopActivity() },
  )
  steps.push({ name: 'telling the searches to end', run: () => void p.searches.stop() }, { name: 'the git calls still running', run: () => p.git.stopAll() })
  steps.push(
    { name: 'the linked machines', run: () => p.links.stop() },
    {
      name: 'mini app processes, sessions and sign-ins',
      run: () => both(() => p.apps.dispose(), () => both(() => p.sessions.disposeAll(), () => p.signIns.stop())),
    },
    { name: 'mini app change signals', run: () => p.appChanges.dispose() },
    { name: 'the themes watcher', run: () => p.themes.close() },
    { name: 'the reports watcher', run: () => p.reports.close() },
    { name: 'mini app views in conversations', run: () => p.inlineViews.dispose() },
    { name: 'mini app views', run: () => p.views.dispose() },
    { name: 'the process stops still running', run: () => p.stops.settled(Math.max(0, began + STOPS_SETTLE_MS - Date.now())) },
    { name: 'the searches still running', run: () => p.searches.stop() },
    { name: 'the server', run: () => p.server.close() },
    { name: 'the store', run: () => p.store.close() },
  )
  return steps
}

export class Shutdown {
  private began = false
  private ending: Promise<void> | null = null

  constructor(
    private readonly o: {
      plan: () => Step[]
      log: (line: string) => void
      stopLog: () => void
      exit: (code: number) => void
      pid: number
      boundMs?: number
      setTimer?: (f: () => void, ms: number) => void
      beforeLeave?: () => Promise<void> | undefined
    },
  ) {}

  private forced = false
  private exited = false

  get leaving(): boolean {
    return this.began
  }

  leave(code = 0): Promise<void> {
    if (this.ending) return this.ending
    this.began = true
    let before: Promise<void> | undefined
    try {
      before = this.o.beforeLeave?.()?.catch(() => {})
    } catch {}
    const stop = () => runSteps(this.o.plan(), this.o.log)
    const stopped = before ? before.then(stop) : stop()
    const setTimer = this.o.setTimer ?? ((f, ms) => void setTimeout(f, ms).unref())
    setTimer(() => this.force(`did not finish within ${this.o.boundMs ?? SHUTDOWN_BOUND_MS}ms`), this.o.boundMs ?? SHUTDOWN_BOUND_MS)
    this.ending = stopped
      .catch((err: unknown) => {
        this.o.log(`[agent-host] a step of shutting down failed; leaving anyway: ${(err as Error)?.stack ?? String(err)}`)
      })
      .then(() => {
        if (this.forced) return
        this.o.log(`[agent-host] shutting down (pid ${this.o.pid}, stopped)`)
        this.exited = true
        this.o.stopLog()
        this.o.exit(code)
      })
    return this.ending
  }

  force(why: string): void {
    if (this.forced || this.exited) return
    this.forced = true
    this.o.log(`[agent-host] shutting down now (pid ${this.o.pid}): ${why}; whatever was still stopping is left as it is`)
    this.o.stopLog()
    this.o.exit(1)
  }
}

export const SHUTDOWN_BOUND_MS = 10_000
