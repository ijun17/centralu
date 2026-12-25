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

const CASE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['a', 'A'],
  ['b', 'B'],
  ['c', 'C'],
  ['k', 'K'],
  ['x', 'X'],
  ['y', 'Y'],
  ['z', 'Z'],
  ['é', 'É'],
  ['ı', 'ı'],
  ['K', 'K'],
  ['ß', 'ß'],
  ['µ', 'µ'],
]
const OTHER_CASE = new Map<string, string>(
  CASE_PAIRS.flatMap(([lo, up]): Array<[string, string]> => [
    [lo, up],
    [up, lo],
  ]),
)
const FOLDED = new Map<string, string>(
  CASE_PAIRS.flatMap(([lo, up]): Array<[string, string]> => [
    [lo, lo],
    [up, lo],
  ]),
)

export function name(r: Rng): string {
  const chars = [...'aAbBcCkKxXyYzZ019_-.éÉ한ıßµ', 'K']
  let s = ''
  const n = r.int(1, 8)
  for (let i = 0; i < n; i++) s += r.pick(chars)
  return s === '.' || s === '..' || /\.$/.test(s) ? `${s}x` : s
}

export function recase(r: Rng, s: string): string {
  return [...s].map((c) => (r.bool() ? (OTHER_CASE.get(c) ?? c) : c)).join('')
}

export function sameOnNtfs(a: string, b: string): boolean {
  const fold = (s: string) => [...s].map((c) => FOLDED.get(c) ?? c).join('')
  return fold(a) === fold(b)
}
