export type ReloadBudget = {
  allow(key: string, now?: number): boolean
  size(): number
}

export function reloadBudget(limit: number, windowMs: number): ReloadBudget {
  const reopens = new Map<string, number[]>()
  return {
    allow(key, now = Date.now()) {
      for (const [k, times] of reopens) {
        if (times.every((t) => now - t >= windowMs)) reopens.delete(k)
      }
      const recent = (reopens.get(key) ?? []).filter((t) => now - t < windowMs)
      const ok = recent.length < limit
      if (ok) recent.push(now)
      reopens.set(key, recent)
      return ok
    },
    size: () => reopens.size,
  }
}
