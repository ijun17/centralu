import type { GitCommit } from '@cc/protocol/client'

export type GraphRow = {
  sha: string
  lane: number
  above: number[]
  below: number[]
  edges: number[]
}

export function layoutCommits(commits: GitCommit[]): GraphRow[] {
  const lanes: (string | null)[] = []
  const active = (): number[] => lanes.flatMap((v, i) => (v === null ? [] : [i]))
  const alloc = (sha: string): number => {
    const free = lanes.indexOf(null)
    const at = free === -1 ? lanes.length : free
    lanes[at] = sha
    return at
  }

  const rows: GraphRow[] = []
  const drawn = new Set<string>()
  for (const c of commits) {
    const above = active()

    let lane = lanes.indexOf(c.sha)
    if (lane === -1) lane = alloc(c.sha)

    for (let i = 0; i < lanes.length; i++) if (lanes[i] === c.sha) lanes[i] = null
    drawn.add(c.sha)

    const edges: number[] = []
    for (const [n, parent] of c.parents.entries()) {
      if (drawn.has(parent)) continue
      const held = lanes.indexOf(parent)
      if (held !== -1) {
        edges.push(held)
      } else if (n === 0) {
        lanes[lane] = parent
        edges.push(lane)
      } else {
        edges.push(alloc(parent))
      }
    }

    rows.push({ sha: c.sha, lane, above, below: active(), edges: [...new Set(edges)] })
  }
  return rows
}

export function laneCount(rows: GraphRow[]): number {
  let max = 0
  for (const r of rows) {
    for (const l of [r.lane, ...r.above, ...r.below]) if (l > max) max = l
  }
  return max + 1
}
