import { isSign, type StyleToken } from './style-tokens.js'

export const LONGEST_LENGTH = 1000

export class StyleValue {
  private at = 0
  readonly animations: { name: string; lasts: number }[] = []

  constructor(private readonly tokens: readonly StyleToken[]) {}

  get done(): boolean {
    return this.at >= this.tokens.length
  }

  get next(): StyleToken | undefined {
    return this.tokens[this.at]
  }

  take(): StyleToken | undefined {
    return this.tokens[this.at++]
  }

  word(allowed: ReadonlySet<string>): string | null {
    const token = this.next
    if (token?.kind !== 'word' || !allowed.has(token.text) || this.opensCall()) return null
    this.at++
    return token.text
  }

  sign(sign: string): boolean {
    if (!isSign(this.next, sign)) return false
    this.at++
    return true
  }

  call(allowed: ReadonlySet<string>): string | null {
    const token = this.next
    if (token?.kind !== 'word' || !allowed.has(token.text) || !this.opensCall()) return null
    this.at += 2
    return token.text
  }

  number(min: number, max: number, units: ReadonlySet<string>): { amount: number; unit: string } | null {
    const token = this.next
    if (token?.kind !== 'number' || !units.has(token.unit)) return null
    const amount = Number(token.text)
    if (amount < min || amount > max) return null
    this.at++
    return { amount, unit: token.unit }
  }

  attempt<T>(read: (value: StyleValue) => T | null): T | null {
    const start = this.at
    const found = read(this)
    if (found === null) this.at = start
    return found
  }

  private opensCall(): boolean {
    const after = this.tokens[this.at + 1]
    return isSign(after, '(') && after?.spaced === false
  }
}

export type Read = (value: StyleValue) => string | null

export const words = (...allowed: string[]): Read => {
  const set = new Set(allowed)
  return (value) => value.word(set)
}

export const numberIn = (min: number, max: number): Read => (value) => {
  const found = value.number(min, max, new Set(['']))
  return found && String(found.amount)
}

export const measured = (min: number, units: readonly string[], max = LONGEST_LENGTH): Read => (value) => {
  const found = value.number(min, max, new Set([...units, '']))
  if (!found || (found.unit === '' && found.amount !== 0)) return null
  return `${found.amount}${found.unit}`
}
const LENGTH_UNITS = ['px', 'em', '%']
export const size = measured(0, LENGTH_UNITS)
export const shift = measured(-LONGEST_LENGTH, LENGTH_UNITS)

export const first = (...reads: Read[]): Read => (value) => {
  for (const read of reads) {
    const found = value.attempt(read)
    if (found !== null) return found
  }
  return null
}

export const upTo = (most: number, read: Read): Read => (value) => {
  const found: string[] = []
  while (!value.done && found.length < most) {
    const one = read(value)
    if (one === null) return null
    found.push(one)
  }
  return found.length > 0 ? found.join(' ') : null
}

export const separated = (most: number, read: Read): Read => (value) => {
  const found: string[] = []
  do {
    const one = read(value)
    if (one === null) return null
    found.push(one)
  } while (found.length < most && value.sign(','))
  return found.join(', ')
}

export const anyOrder = (reads: Record<string, Read>, needed: readonly string[]): Read => (value) => {
  const found = new Map<string, string>()
  while (!value.done && !isSign(value.next, ',')) {
    const hit = Object.entries(reads).find(([part, read]) => {
      if (found.has(part)) return false
      const one = value.attempt(read)
      if (one !== null) found.set(part, one)
      return one !== null
    })
    if (!hit) return null
  }
  return needed.every((part) => found.has(part)) ? Object.keys(reads).flatMap((part) => found.get(part) ?? []).join(' ') : null
}
