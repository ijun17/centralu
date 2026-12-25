import type { LayoutCondition, LayoutTextPart } from './layout.js'
import { isLayoutFlag, LAYOUT_FACTS, LAYOUT_LISTS, type LayoutList, type LayoutThing } from './names.js'

type InReach = ReadonlySet<LayoutThing>

const thingIn = (name: string | undefined, things: InReach): LayoutThing | null => [...things].find((t) => t === name) ?? null

function listIn(name: string, things: InReach): LayoutList | null {
  const list = LAYOUT_LISTS.get(name)
  return list && (list.within === null || things.has(list.within)) ? list.name : null
}

export function readCondition(text: string, things: InReach): LayoutCondition | null {
  const list = listIn(text, things)
  if (list) return { list }
  const [owner, fact, ...rest] = text.split('.')
  const of = thingIn(owner, things)
  return of && rest.length === 0 && isLayoutFlag(fact) && LAYOUT_FACTS.get(fact)?.of.includes(of) ? { flag: fact, of } : null
}

export function readValue(text: string, things: InReach): LayoutTextPart | null {
  const dot = text.lastIndexOf('.')
  const [owner, last] = [text.slice(0, dot), text.slice(dot + 1)]
  const count = listIn(owner, things)
  if (last === 'count' && count) return { count }
  const name = thingIn(owner, things)
  return last === 'name' && name ? { name } : null
}
