import type { Rng } from '../property.test-helpers.js'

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
