export type Rng = {
  next(): number
  int(lo: number, hi: number): number
  pick<T>(items: readonly T[]): T
  bool(p?: number): boolean
}

function rng(seed: number): Rng {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (items) => items[Math.floor(next() * items.length)]!,
    bool: (p = 0.5) => next() < p,
  }
}

const SEED = Number(process.env.CC_PROPERTY_SEED ?? 1599)

export function forAll<T>(make: (r: Rng) => T, check: (value: T) => void, runs = 300): void {
  for (let i = 0; i < runs; i++) {
    const seed = SEED + i
    const value = make(rng(seed))
    try {
      check(value)
    } catch (e) {
      throw failedFor(seed, value, e)
    }
  }
}

export async function forAllAsync<T>(make: (r: Rng) => T, check: (value: T) => Promise<void>, runs = 300): Promise<void> {
  const values: T[] = []
  forAll(make, (value) => void values.push(value), runs)
  for (const [i, value] of values.entries()) {
    await check(value).catch((e: unknown) => {
      throw failedFor(SEED + i, value, e)
    })
  }
}

function failedFor(seed: number, value: unknown, e: unknown): Error {
  const error = e as Error
  error.message = `property failed for CC_PROPERTY_SEED=${seed} on ${JSON.stringify(value)}: ${error.message}`
  return error
}

export async function forAllRuns<Step>(step: (r: Rng) => Step, length: number, check: (steps: Step[]) => Promise<void>, runs: number): Promise<void> {
  const failure = (steps: Step[]) => check(steps).then(() => null, (e: Error) => e)
  for (let i = 0; i < runs; i++) {
    const seed = SEED + i
    const r = rng(seed)
    let steps = Array.from({ length }, () => step(r))
    let error = await failure(steps)
    if (!error) continue
    for (let size = length >> 1; size > 0; ) {
      const before = steps.length
      for (let at = 0; at < steps.length; ) {
        const fewer = steps.toSpliced(at, size)
        const still = await failure(fewer)
        if (still) [steps, error] = [fewer, still]
        else at += size
      }
      if (size > 1 || steps.length === before) size >>= 1
    }
    error.message = `property failed for CC_PROPERTY_SEED=${seed}, cut from ${length} to ${steps.length} steps:\n${steps.map((s) => JSON.stringify(s)).join('\n')}\n${error.message}`
    throw error
  }
}
