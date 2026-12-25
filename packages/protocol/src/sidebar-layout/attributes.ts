import { oneOf, shortQuote, type Faults } from './faults.js'

export type Attribute = { name: string; value: string }

const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/y
const ATTRIBUTES: ReadonlySet<string> = new Set(['for', 'if', 'press', 'class'])

export function readAttributes(text: string, start: number, line: number, faults: Faults): { attributes: Attribute[]; end: number } {
  const attributes: Attribute[] = []
  let end = start
  ATTRIBUTE.lastIndex = start
  for (let hit = ATTRIBUTE.exec(text); hit; hit = ATTRIBUTE.exec(text)) {
    end = ATTRIBUTE.lastIndex
    const name = hit[1] ?? ''
    if (!ATTRIBUTES.has(name)) faults.add(line, `${shortQuote(name)} is no attribute of this format. Attributes: ${oneOf(ATTRIBUTES)}.`)
    if (attributes.some((a) => a.name === name)) faults.add(line, `${name} is written twice.`)
    attributes.push({ name, value: (hit[2] ?? hit[3] ?? '').trim() })
  }
  return { attributes, end }
}
