import { LAYOUT_LIMITS } from './limits.js'

export type LayoutFault = { line: number; reason: string }

export class TooManyFaults extends Error {}

export class Faults {
  readonly list: LayoutFault[] = []

  add(line: number, reason: string): void {
    this.list.push({ line, reason })
    if (this.list.length >= LAYOUT_LIMITS.faults) throw new TooManyFaults()
  }

  refuse(line: number, reason: string): null {
    this.add(line, reason)
    return null
  }

  overLimit(line: number, reason: string): never {
    this.list.push({ line, reason })
    throw new TooManyFaults()
  }
}

export function lineFinder(text: string): (index: number) => number {
  const starts = [0]
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) starts.push(at + 1)
  return (index) => {
    let low = 0
    let high = starts.length
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if ((starts[middle] ?? 0) <= index) low = middle
      else high = middle
    }
    return low + 1
  }
}

export const shortQuote = (text: string): string => `"${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`
export const oneOf = (names: Iterable<string>): string => [...names].join(', ')
