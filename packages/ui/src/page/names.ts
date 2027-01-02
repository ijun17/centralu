import { PAGE_NAMES, PLACED_PARTS } from '@cc/protocol/page-names'

type Facts = readonly string[]

const NAMES: ReadonlyMap<string, Facts> = new Map(Object.values(PAGE_NAMES).flatMap((names) => Object.entries<Facts>(names)))
const PLACED: ReadonlyMap<string, Facts> = new Map(Object.entries<Facts>(PLACED_PARTS))
const FACTS: ReadonlySet<string> = new Set([...NAMES.values()].flat())

export const factsOfName = (name: string): Facts | undefined => NAMES.get(name)
export const factsOfPlaced = (name: string): Facts | undefined => PLACED.get(name)
export const isFact = (name: string): boolean => FACTS.has(name)
export const placedNames = (): string => [...PLACED.keys()].join(', ')
