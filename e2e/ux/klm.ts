export type Operator = 'K' | 'P' | 'B' | 'H' | 'M' | 'R'
export type Hand = 'keyboard' | 'mouse'

export const SECONDS = { K: 0.28, B: 0.1, H: 0.4, M: 1.35 } as const

const FITTS = { a: 0.8, b: 0.1 } as const

const HICK_BITS_SECONDS = 0.15

export type Box = { x: number; y: number; width: number; height: number }
export type Point = { x: number; y: number }

export type Pointing = {
  from: Point
  to: Point
  D: number
  W: number
  ID: number
  seconds: number
}

export type Choice = { n: number; bits: number; seconds: number }

export type Step =
  | {
      kind: 'press'
      label: string
      keys: string[]
      continues?: boolean
      redundant?: boolean
      choice?: Choice
    }
  | { kind: 'type'; label: string; text: string; strokes: number; string: 'constant' | 'variable' }
  | { kind: 'click'; label: string; role: 'command' | 'argument'; continues?: boolean; pointing: Pointing | null; choice?: Choice }
  | { kind: 'point'; label: string; pointing: Pointing | null }
  | { kind: 'drag'; label: string; grab: Pointing | null; drop: Pointing | null }
  | { kind: 'wait'; label: string; ms: number }

export type Op = { op: Operator; seconds: number; step: number; why?: string }

export function strokesOf(text: string): number {
  let n = 0
  for (const ch of text) n += /[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(ch) ? 2 : 1
  return n
}

export function chordKeys(chord: string): string[] {
  const keys: string[] = []
  let building = ''
  for (const ch of chord) {
    if (ch === '+' && building) {
      keys.push(building)
      building = ''
    } else building += ch
  }
  keys.push(building)
  return keys
}

export function widthAlong(box: Box, dx: number, dy: number): number {
  const len = Math.hypot(dx, dy)
  if (len === 0) return Math.min(box.width, box.height)
  const ux = Math.abs(dx) / len
  const uy = Math.abs(dy) / len
  const across = ux > 0 ? box.width / ux : Infinity
  const down = uy > 0 ? box.height / uy : Infinity
  return Math.min(across, down)
}

export function fittsSeconds(D: number, W: number, c: { a: number; b: number } = FITTS): number {
  return c.a + c.b * Math.log2(D / W + 1)
}

export function pointing(from: Point, box: Box, c: { a: number; b: number } = FITTS): Pointing | null {
  const inside = from.x >= box.x && from.x <= box.x + box.width && from.y >= box.y && from.y <= box.y + box.height
  if (inside) return null
  const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const dx = to.x - from.x
  const dy = to.y - from.y
  const D = Math.hypot(dx, dy)
  const W = widthAlong(box, dx, dy)
  const ID = Math.log2(D / W + 1)
  return { from, to, D, W, ID, seconds: fittsSeconds(D, W, c) }
}

export function hick(n: number): Choice {
  const bits = Math.log2(n + 1)
  return { n, bits, seconds: HICK_BITS_SECONDS * bits }
}

type Candidate = Op & { rule?: 'keep' | 'rule1?' | 'rule2' | 'rule3' | 'rule4-constant' | 'rule4-variable' }

function physical(steps: Step[], hand: Hand): Candidate[] {
  const out: Candidate[] = []
  let at = hand
  const reach = (to: Hand, step: number) => {
    if (at === to) return
    out.push({ op: 'H', seconds: SECONDS.H, step, why: `hand to the ${to}` })
    at = to
  }
  steps.forEach((s, i) => {
    const before = previousAction(steps, i)
    if (s.kind === 'press') {
      reach('keyboard', i)
      const terminates = before?.kind === 'type'
      const rule: Candidate['rule'] = s.redundant
        ? 'rule3'
        : s.continues
          ? 'rule2'
          : terminates
            ? before.string === 'constant'
              ? 'rule4-constant'
              : 'rule4-variable'
            : 'rule1?'
      out.push({ op: 'M', seconds: SECONDS.M, step: i, rule })
      for (const _ of s.keys) out.push({ op: 'K', seconds: SECONDS.K, step: i })
    } else if (s.kind === 'type') {
      reach('keyboard', i)
      for (let k = 0; k < s.strokes; k++) out.push({ op: 'K', seconds: SECONDS.K, step: i })
    } else if (s.kind === 'click') {
      reach('mouse', i)
      if (s.role === 'command') out.push({ op: 'M', seconds: SECONDS.M, step: i, rule: s.continues ? 'rule2' : 'rule1?' })
      if (s.pointing) out.push({ op: 'P', seconds: s.pointing.seconds, step: i })
      out.push({ op: 'B', seconds: SECONDS.B, step: i }, { op: 'B', seconds: SECONDS.B, step: i })
    } else if (s.kind === 'point') {
      reach('mouse', i)
      if (s.pointing) out.push({ op: 'P', seconds: s.pointing.seconds, step: i })
    } else if (s.kind === 'drag') {
      reach('mouse', i)
      out.push({ op: 'M', seconds: SECONDS.M, step: i, rule: 'rule1?' })
      if (s.grab) out.push({ op: 'P', seconds: s.grab.seconds, step: i })
      out.push({ op: 'B', seconds: SECONDS.B, step: i })
      if (s.drop) out.push({ op: 'P', seconds: s.drop.seconds, step: i })
      out.push({ op: 'B', seconds: SECONDS.B, step: i })
    } else {
      out.push({ op: 'R', seconds: 0, step: i })
    }
  })
  return out
}

function previousAction(steps: Step[], i: number): Step | undefined {
  for (let j = i - 1; j >= 0; j--) if (steps[j]!.kind !== 'wait') return steps[j]
  return undefined
}

function placeMentals(candidates: Candidate[]): Op[] {
  const out: Op[] = []
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!
    if (c.op !== 'M') {
      out.push(strip(c))
      continue
    }
    if (c.rule === 'rule2' || c.rule === 'rule3' || c.rule === 'rule4-constant') continue
    if (c.rule === 'rule1?') {
      const prev = lastPhysical(out)
      const next = candidates[i + 1]
      if (prev?.op === 'P' && (next?.op === 'K' || next?.op === 'B')) continue
    }
    out.push(strip(c))
  }
  return out
}

function strip(c: Candidate): Op {
  const { rule: _, ...op } = c
  return op
}

function lastPhysical(ops: Op[]): Op | undefined {
  for (let i = ops.length - 1; i >= 0; i--) if (ops[i]!.op !== 'H' && ops[i]!.op !== 'R') return ops[i]
  return undefined
}

export function encode(steps: Step[], hand: Hand): Op[] {
  return placeMentals(physical(steps, hand))
}

export function operatorString(ops: Op[]): string {
  const parts: string[] = []
  for (let i = 0; i < ops.length; ) {
    let j = i
    while (j < ops.length && ops[j]!.op === ops[i]!.op) j++
    const n = j - i
    if (n >= 3) parts.push(`${n}${ops[i]!.op}`)
    else for (let k = 0; k < n; k++) parts.push(ops[i]!.op)
    i = j
  }
  return parts.join(' ')
}

export type Counts = Record<Operator, number>

function countOps(ops: Op[]): Counts {
  const counts: Counts = { K: 0, P: 0, B: 0, H: 0, M: 0, R: 0 }
  for (const o of ops) counts[o.op]++
  return counts
}

export type StepReport = {
  kind: Step['kind']
  label: string
  operators: string
  seconds: number
  pointer?: { D: number; W: number; ID: number }
  choice?: Choice
  waitMs?: number
}

export type Access = 'discoverable' | 'shortcut'

const ACCESS_ORDER: readonly Access[] = ['discoverable', 'shortcut']

export type TaskResult = {
  id: string
  task: string
  path: 'keyboard' | 'mouse' | 'mixed'
  access: Access
  operators: string
  counts: Counts
  seconds: number
  waitMs: number
  travelPx: number
  steps: StepReport[]
  notes: string[]
  breaches: string[]
}

const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits

export function analyse(
  meta: { id: string; task: string; path: TaskResult['path']; access: Access; notes?: string[] },
  steps: Step[],
  hand: Hand,
): Omit<TaskResult, 'breaches'> {
  const ops = encode(steps, hand)
  const counts = countOps(ops)
  const seconds = ops.reduce((t, o) => t + o.seconds, 0)
  const waitMs = steps.reduce((t, s) => t + (s.kind === 'wait' ? s.ms : 0), 0)
  const travelPx = steps.reduce(
    (t, s) => t + ((s.kind === 'click' || s.kind === 'point') && s.pointing ? s.pointing.D : s.kind === 'drag' ? (s.grab?.D ?? 0) + (s.drop?.D ?? 0) : 0),
    0,
  )
  const notes = [...(meta.notes ?? [])]
  const reports = steps.map<StepReport>((s, i) => {
    const mine = ops.filter((o) => o.step === i)
    const r: StepReport = { kind: s.kind, label: s.label, operators: operatorString(mine), seconds: round(mine.reduce((t, o) => t + o.seconds, 0)) }
    if ((s.kind === 'click' || s.kind === 'point') && s.pointing) {
      r.pointer = { D: Math.round(s.pointing.D), W: Math.round(s.pointing.W), ID: round(s.pointing.ID) }
    }
    if (s.kind === 'drag' && s.drop) r.pointer = { D: Math.round(s.drop.D), W: Math.round(s.drop.W), ID: round(s.drop.ID) }
    if ((s.kind === 'press' || s.kind === 'click') && s.choice) {
      r.choice = { n: s.choice.n, bits: round(s.choice.bits), seconds: round(s.choice.seconds) }
    }
    if (s.kind === 'wait') r.waitMs = Math.round(s.ms)
    return r
  })
  for (const r of reports) {
    if (r.choice) notes.push(`${r.label}: a choice among ${r.choice.n} (Hick–Hyman ${r.choice.seconds} s, not added)`)
  }
  return {
    id: meta.id,
    task: meta.task,
    path: meta.path,
    access: meta.access,
    operators: operatorString(ops.filter((o) => o.op !== 'R')),
    counts,
    seconds: round(seconds),
    waitMs: Math.round(waitMs),
    travelPx: Math.round(travelPx),
    steps: reports,
    notes,
  }
}

export type Budget = {
  seconds?: number
  operators?: number
  travelPx?: number
} & Partial<Record<Exclude<Operator, 'R'>, number>>

export function budgetBreaches(r: Pick<TaskResult, 'seconds' | 'counts' | 'travelPx'>, budget: Budget | undefined): string[] {
  if (!budget) return []
  const out: string[] = []
  const operators = r.counts.K + r.counts.P + r.counts.B + r.counts.H + r.counts.M
  if (budget.seconds !== undefined && r.seconds > budget.seconds) out.push(`KLM time ${r.seconds} s > budget ${budget.seconds} s`)
  if (budget.operators !== undefined && operators > budget.operators) out.push(`operators ${operators} > budget ${budget.operators}`)
  if (budget.travelPx !== undefined && r.travelPx > budget.travelPx) out.push(`pointer travel ${r.travelPx} px > budget ${budget.travelPx} px`)
  for (const op of ['K', 'P', 'B', 'H', 'M'] as const) {
    const max = budget[op]
    if (max !== undefined && r.counts[op] > max) out.push(`${op} ${r.counts[op]} > budget ${max}`)
  }
  return out
}

export type PendingTask = { id: string; task: string; path: TaskResult['path']; access: Access; waitingOn: string; reason: string }

export type Report = {
  version: 2
  engine: string
  constants: { seconds: typeof SECONDS; fitts: typeof FITTS; hickSecondsPerBit: number }
  tasks: TaskResult[]
  pending: PendingTask[]
}

export function makeReport(engine: string, tasks: TaskResult[], pending: PendingTask[]): Report {
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return {
    version: 2,
    engine,
    constants: { seconds: SECONDS, fitts: FITTS, hickSecondsPerBit: HICK_BITS_SECONDS },
    tasks: [...tasks].sort(byId),
    pending: [...pending].sort(byId),
  }
}

const opsTotal = (c: Counts) => c.K + c.P + c.B + c.H + c.M
const cell = (s: string) => s.replace(/\|/g, '\\|')

const ACCESS_HEADING: Record<Access, string> = {
  discoverable: 'Discoverable paths: everything needed is on screen (the headline; budgets apply)',
  shortcut: 'Expert paths: need a shortcut known beforehand (reported apart, never the headline)',
}

const byAccess = <T extends { access?: Access }>(items: readonly T[], access: Access) =>
  items.filter((x) => (x.access ?? 'discoverable') === access)

export function formatReport(r: Report): string {
  const lines: string[] = []
  for (const access of ACCESS_ORDER) {
    const tasks = byAccess(r.tasks, access)
    if (tasks.length === 0) continue
    if (lines.length > 0) lines.push('')
    lines.push(
      `#### ${ACCESS_HEADING[access]}`,
      '',
      `| Task | Path | Operators | K | P | B | H | M | Ops | KLM s | Travel px | R (measured ms) |`,
      `|---|---|---|---|---|---|---|---|---|---|---|---|`,
    )
    for (const t of tasks) {
      const c = t.counts
      lines.push(
        `| ${cell(t.id)} | ${t.path} | \`${t.operators}\` | ${c.K} | ${c.P} | ${c.B} | ${c.H} | ${c.M} | ${opsTotal(c)} | ${t.seconds.toFixed(2)} | ${t.travelPx} | ${c.R} (${t.waitMs}) |`,
      )
    }
  }
  if (r.pending.length > 0) {
    lines.push('', '| Pending task | Access | Path | Waiting on | Why |', '|---|---|---|---|---|')
    for (const access of ACCESS_ORDER) {
      for (const p of byAccess(r.pending, access)) lines.push(`| ${cell(p.id)} | ${access} | ${p.path} | ${p.waitingOn} | ${cell(p.reason)} |`)
    }
  }
  const breached = r.tasks.filter((t) => t.breaches.length > 0)
  if (breached.length > 0) {
    lines.push('', 'Over budget:')
    for (const t of breached) for (const b of t.breaches) lines.push(`- ${t.id}: ${b}`)
  }
  return lines.join('\n')
}

const signed = (n: number, digits = 0) => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(digits)

export function compareReports(a: Report, b: Report): string {
  const before = new Map(a.tasks.map((t) => [t.id, t]))
  const after = new Map(b.tasks.map((t) => [t.id, t]))
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort()
  const accessOf = (id: string): Access => after.get(id)?.access ?? before.get(id)?.access ?? 'discoverable'
  const lines: string[] = []
  for (const access of ACCESS_ORDER) {
    const mine = ids.filter((id) => accessOf(id) === access)
    if (mine.length === 0) continue
    if (lines.length > 0) lines.push('')
    lines.push(
      `#### ${ACCESS_HEADING[access]}`,
      '',
      `| Task | Ops before → after | KLM s before → after | Δ s | Travel px Δ | Operators after |`,
      `|---|---|---|---|---|---|`,
    )
    for (const id of mine) {
      const x = before.get(id)
      const y = after.get(id)
      if (!x && y) lines.push(`| ${cell(id)} | added → ${opsTotal(y.counts)} | — → ${y.seconds.toFixed(2)} | | | \`${y.operators}\` |`)
      else if (x && !y) lines.push(`| ${cell(id)} | ${opsTotal(x.counts)} → removed | ${x.seconds.toFixed(2)} → — | | | |`)
      else if (x && y) {
        const ds = y.seconds - x.seconds
        const changed = x.operators !== y.operators ? ` (was \`${x.operators}\`)` : ''
        lines.push(
          `| ${cell(id)} | ${opsTotal(x.counts)} → ${opsTotal(y.counts)} | ${x.seconds.toFixed(2)} → ${y.seconds.toFixed(2)} | ${signed(ds, 2)} | ${signed(y.travelPx - x.travelPx)} | \`${y.operators}\`${changed} |`,
        )
      }
    }
  }
  return lines.join('\n')
}
