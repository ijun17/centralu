import { oneOf } from './faults.js'
import type { LayoutElement } from './layout.js'
import { LAYOUT_ELEMENTS, type LayoutElementDef, type LayoutElementName, type LayoutThing } from './names.js'

export type OpenElement = {
  node: LayoutElement
  line: number
  thing: LayoutThing | null
  things: ReadonlySet<LayoutThing>
  row: LayoutElement | null
  scrolls: boolean
}
export type Holders = Map<LayoutElement | null, Set<string>>

export const nearest = (open: readonly OpenElement[], name: LayoutThing): LayoutElement | null => open.findLast((o) => o.node.name === name)?.node ?? null

const HOLDERS: ReadonlySet<string | undefined> = new Set(['box', 'thing'])
export const takesInside = (name: LayoutElementName): boolean => HOLDERS.has(LAYOUT_ELEMENTS.get(name)?.kind)

export function misplaced(def: LayoutElementDef, open: readonly OpenElement[], holders: Holders): string | null {
  const { thing, row, scrolls } = open.at(-1) ?? { thing: null, row: null, scrolls: false }
  const tag = `<${def.name}>`
  switch (def.kind) {
    case 'thing':
      return row ? `${tag} cannot stand inside a <row>.` : null
    case 'children':
      if (thing !== 'session' || row) return `${tag} stands in a <session>, beside its <row>.`
      return nearest(open, 'session')?.list?.startsWith('sessions.') ? `${tag} cannot stand in a list of one look: the sessions a session started are in these lists themselves.` : onlyOnce(holders, nearest(open, 'session'), def.name)
    case 'row part':
      if (!row) return `${tag} stands in a <row>.`
      return thing && def.standsFor.some((t) => t === thing) ? onlyOnce(holders, row, def.name) : `A ${thing}'s <row> has no ${tag}. It is for: ${oneOf(def.standsFor)}.`
    case 'ready part':
      return thing || row ? `${tag} stands outside every list and <row>.` : onlyOnce(holders, null, def.name)
    case 'box':
      if (def.name === 'row') return thing === null || row ? `${tag} stands in a <project>, <session> or <miniapp>, and not in another <row>.` : null
      if (def.name === 'fold') return thing === null || row ? `${tag} stands in a <project>, <session> or <miniapp>, beside its <row>.` : null
      if (def.name === 'scroll') return thing || scrolls ? `${tag} stands outside every list and every other <scroll>.` : onlyOnce(holders, null, def.name)
      return null
  }
}

function onlyOnce(holders: Holders, holder: LayoutElement | null, name: string): string | null {
  const had = holders.get(holder) ?? new Set()
  holders.set(holder, had)
  if (had.has(name)) return `<${name}> stands only once in ${holder ? `a <${holder.name}>` : 'a file'}.`
  had.add(name)
  return null
}
