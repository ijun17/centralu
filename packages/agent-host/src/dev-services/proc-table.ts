export type ParentRow = { pid: number; ppid: number }

export function descendants(rows: readonly ParentRow[], roots: readonly number[]): Set<number> {
  const byParent = new Map<number, number[]>()
  for (const r of rows) {
    const kids = byParent.get(r.ppid)
    if (kids) kids.push(r.pid)
    else byParent.set(r.ppid, [r.pid])
  }
  const seen = new Set<number>(roots)
  const queue = [...roots]
  for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
    for (const kid of byParent.get(pid) ?? []) {
      if (seen.has(kid)) continue
      seen.add(kid)
      queue.push(kid)
    }
  }
  return seen
}

export function ancestors(rows: readonly ParentRow[], roots: readonly number[]): Set<number> {
  const parentOf = new Map(rows.map((r) => [r.pid, r.ppid]))
  const seen = new Set<number>()
  for (const root of roots) {
    for (let pid = parentOf.get(root); pid !== undefined && !seen.has(pid); pid = parentOf.get(pid)) seen.add(pid)
  }
  return seen
}
