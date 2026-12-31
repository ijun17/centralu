import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import type { RpcMethodName } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import { raceTimeout } from '../timing.js'

const STARTS_NO_PROGRAM: ReadonlySet<string> = new Set<RpcMethodName>([
  'sessions.list',
  'grid.get',
  'agents.known',
  'prefs.get',
  'miniapps.list',
  'themes.list',
  'machines.list',
  'workspace.load',
])

const PROJECTS = 'projects.list' satisfies RpcMethodName

export function answeredBeforeProgramsStart(method: string, params: unknown): boolean {
  if (method === PROJECTS) return isObj(params) && params.withoutGit === true
  return STARTS_NO_PROGRAM.has(method)
}

const FIRST_SCREEN_WAIT_MS = 3_000
const HELD_TICK_MS = 10

export class FirstScreen {
  private readonly left = new Set<string>([...STARTS_NO_PROGRAM, PROJECTS])
  private readonly thread = monitorEventLoopDelay({ resolution: HELD_TICK_MS })
  private askedAt: number | undefined
  private end = (_: 'shown' | 'returned') => {}
  readonly over: Promise<void>

  constructor(windowComes: boolean, listens: Promise<unknown>, say: (line: string) => void) {
    if (!windowComes) {
      this.over = Promise.resolve()
      return
    }
    this.thread.enable()
    const end = new Promise<'shown' | 'returned'>((resolve) => (this.end = resolve))
    this.over = listens.then(() => raceTimeout(end, FIRST_SCREEN_WAIT_MS, 'late')).then((how) => {
      this.thread.disable()
      if (how === 'late') say(`[agent-host] the first screen's lists did not all come within ${FIRST_SCREEN_WAIT_MS} ms; left: ${[...this.left].join(', ')}`)
      if (how !== 'shown') return
      const held = Math.max(0, Math.round(this.thread.max / 1e6) - HELD_TICK_MS)
      say(`[agent-host] the first screen's lists: asked ${Math.round(this.askedAt ?? 0)} ms and answered ${Math.round(performance.now())} ms after the start; until then the thread was held for ${held} ms at most`)
    })
  }

  asked(method: string, params: unknown): void {
    if (this.left.has(method)) this.askedAt ??= performance.now()
    const windowReturned = method === PROJECTS && !answeredBeforeProgramsStart(method, params)
    if (windowReturned) this.end('returned')
  }

  answered(method: string): void {
    if (this.left.delete(method) && this.left.size === 0) setImmediate(() => this.end('shown'))
  }
}
