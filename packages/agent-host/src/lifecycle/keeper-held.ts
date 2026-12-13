import { isRecord } from '@cc/protocol'

type HeldChild = { id: string; pid: number; kind: string; exit: unknown }

export type ProcRow = { pid: number; pgid: number; tty: string | null }

export type HeldIo = {
  servesChildren(): Promise<boolean>
  askKeeper(line: Record<string, unknown>): Promise<Record<string, unknown>>
  askChildren(lines: Record<string, unknown>[]): Promise<Record<string, unknown>[]>
  processes(): ProcRow[]
  signalGroup(pgid: number, sig: 'SIGTERM' | 'SIGKILL'): void
  self: number
}

const CHILDREN_PROTOCOL = 1
const TERM_GRACE_MS = 3000
const STEP_MS = 250

export type Held = { running: HeldChild[] } | { unknown: string }

function childOf(c: unknown): HeldChild | null {
  if (!isRecord(c) || typeof c.id !== 'string' || typeof c.pid !== 'number') return null
  return { id: c.id, pid: c.pid, kind: typeof c.kind === 'string' ? c.kind : 'pipes', exit: c.exit ?? null }
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function runningHeld(io: HeldIo): Promise<Held> {
  if (!(await io.servesChildren())) return { running: [] }
  let answer: Record<string, unknown>
  try {
    answer = await io.askKeeper({ op: 'children' })
  } catch (e) {
    return { unknown: `the keeper did not answer: ${messageOf(e)}` }
  }
  if (answer.ok !== true) return { unknown: `the keeper answered ${typeof answer.error === 'string' ? `"${answer.error}"` : 'without its children'}` }
  if (!Array.isArray(answer.children)) return { unknown: 'the keeper answered without a list of its children' }
  const listed: HeldChild[] = []
  for (const c of answer.children) {
    const read = childOf(c)
    if (!read) return { unknown: 'the keeper listed a child that cannot be read' }
    listed.push(read)
  }
  return { running: listed.filter((c) => c.exit === null) }
}

export function sessionGroups(rows: readonly ProcRow[], shell: number, self: number): ProcRow[] {
  const leader = rows.find((r) => r.pid === shell)
  const own = rows.find((r) => r.pid === self)
  if (!leader || leader.tty === null || leader.tty === own?.tty) return []
  return rows.filter((r) => r.tty === leader.tty && r.pgid > 1 && r.pid !== self && r.pgid !== own?.pgid)
}

const groupsOf = (rows: readonly ProcRow[]) => [...new Set(rows.map((r) => r.pgid))]

const named = (cs: HeldChild[]) => cs.map((c) => `${c.id} pid ${c.pid}`).join(', ')

export async function endHeld(
  io: HeldIo,
  log: (line: string) => void,
  opts: { graceMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ ended: number; left: number; strays: number }> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const first = await runningHeld(io)
  if ('unknown' in first) {
    log(`[agent-host] could not end what the keeper holds from a host of an earlier build: ${first.unknown}`)
    return { ended: 0, left: 0, strays: 0 }
  }
  const held = first.running
  if (held.length === 0) return { ended: 0, left: 0, strays: 0 }
  log(`[agent-host] the keeper still holds ${held.length} process(es) a host of an earlier build gave it: ending them (${named(held)})`)
  const terminals = held.filter((c) => c.kind === 'pty').map((c) => c.pid)
  const members = (rows: readonly ProcRow[]) => terminals.flatMap((t) => sessionGroups(rows, t, io.self))
  const seen = members(io.processes())
  const signal = async (sig: 'SIGTERM' | 'SIGKILL', cs: HeldChild[], groups: number[]) => {
    if (cs.length > 0) {
      try {
        await io.askChildren([
          { op: 'hello', protocol: CHILDREN_PROTOCOL },
          ...cs.map((c, i) => ({ rid: i + 1, op: 'signal', id: c.id, signal: sig, group: true })),
        ])
      } catch (e) {
        log(`[agent-host] could not send ${sig} to what the keeper holds: ${messageOf(e)}`)
      }
    }
    for (const g of groups) io.signalGroup(g, sig)
  }
  const strays = () => {
    const rows = io.processes()
    const groupOf = new Map(rows.map((r) => [r.pid, r.pgid]))
    const kept = seen.filter((s) => groupOf.get(s.pid) === s.pgid)
    return [...kept, ...members(rows).filter((m) => !kept.some((k) => k.pid === m.pid))]
  }
  const running = async () => {
    const h = await runningHeld(io)
    return 'unknown' in h ? held : h.running
  }
  await signal('SIGTERM', held, groupsOf(seen))
  const graceMs = opts.graceMs ?? TERM_GRACE_MS
  let left = held
  let stray = seen
  for (let waited = 0; waited < graceMs && (left.length > 0 || stray.length > 0); waited += STEP_MS) {
    await sleep(STEP_MS)
    left = await running()
    stray = strays()
  }
  if (left.length > 0 || stray.length > 0) {
    await signal('SIGKILL', left, groupsOf(stray))
    await sleep(STEP_MS)
    left = await running()
    stray = strays()
  }
  if (left.length > 0) log(`[agent-host] ${left.length} process(es) the keeper holds did not end: ${named(left)}`)
  if (stray.length > 0) log(`[agent-host] ${stray.length} process(es) of their terminals did not end: ${stray.map((s) => `pid ${s.pid}`).join(', ')}`)
  return { ended: held.length - left.length, left: left.length, strays: stray.length }
}
