import type { AgentLook } from '../session-state.js'

export const LAYOUT_LIMITS = {
  chars: 64 * 1024,
  elements: 200,
  deep: 12,
  inSessions: 40,
  textPiece: 200,
  selectors: 200,
  selectorTokens: 24,
  faults: 20,
} as const

export type LayoutThing = 'project' | 'session' | 'miniapp'
export type LayoutList = 'projects' | `sessions.${AgentLook}` | 'project.sessions' | 'project.miniapps' | 'miniapp.sessions'
export type LayoutListDef = { of: LayoutThing; within: LayoutThing | null }

const LOOKS = ['waiting', 'stopped', 'working', 'paused', 'finished'] as const satisfies readonly AgentLook[]
const lookList = (look: AgentLook): [LayoutList, LayoutListDef] => [`sessions.${look}`, { of: 'session', within: null }]

export const LAYOUT_LISTS: ReadonlyMap<string, LayoutListDef & { name: LayoutList }> = new Map(
  (
    [
      ['projects', { of: 'project', within: null }],
      ...LOOKS.map(lookList),
      ['project.sessions', { of: 'session', within: 'project' }],
      ['project.miniapps', { of: 'miniapp', within: 'project' }],
      ['miniapp.sessions', { of: 'session', within: 'miniapp' }],
    ] satisfies [LayoutList, LayoutListDef][]
  ).map(([name, def]) => [name, { ...def, name }]),
)

export type LayoutElementName =
  | 'div'
  | 'span'
  | 'scroll'
  | LayoutThing
  | 'row'
  | 'fold'
  | 'children'
  | LayoutRowPart
  | LayoutReadyPart
export type LayoutRowPart = 'name' | 'mark' | 'arrow' | 'badges' | 'counts' | 'actions'
export type LayoutReadyPart = 'search' | 'assistant' | 'grid' | 'report' | 'add-project'

export type LayoutElementDef =
  | { name: 'div' | 'span' | 'scroll' | 'row' | 'fold'; kind: 'box' }
  | { name: LayoutThing; kind: 'thing' }
  | { name: 'children'; kind: 'children' }
  | { name: LayoutRowPart; kind: 'row part'; standsFor: readonly LayoutThing[] }
  | { name: LayoutReadyPart; kind: 'ready part' }

const ANY_THING: readonly LayoutThing[] = ['project', 'session', 'miniapp']

export const LAYOUT_ELEMENTS: ReadonlyMap<string, LayoutElementDef> = new Map(
  (
    [
      { name: 'div', kind: 'box' },
      { name: 'span', kind: 'box' },
      { name: 'scroll', kind: 'box' },
      { name: 'project', kind: 'thing' },
      { name: 'session', kind: 'thing' },
      { name: 'miniapp', kind: 'thing' },
      { name: 'row', kind: 'box' },
      { name: 'fold', kind: 'box' },
      { name: 'children', kind: 'children' },
      { name: 'name', kind: 'row part', standsFor: ANY_THING },
      { name: 'mark', kind: 'row part', standsFor: ['session', 'miniapp'] },
      { name: 'arrow', kind: 'row part', standsFor: ANY_THING },
      { name: 'badges', kind: 'row part', standsFor: ANY_THING },
      { name: 'counts', kind: 'row part', standsFor: ['project'] },
      { name: 'actions', kind: 'row part', standsFor: ANY_THING },
      { name: 'search', kind: 'ready part' },
      { name: 'assistant', kind: 'ready part' },
      { name: 'grid', kind: 'ready part' },
      { name: 'report', kind: 'ready part' },
      { name: 'add-project', kind: 'ready part' },
    ] satisfies LayoutElementDef[]
  ).map((def) => [def.name, def]),
)

export type LayoutFlag = 'selected' | 'folded' | 'away'
export type LayoutFactDef = { of: readonly LayoutThing[]; values: readonly string[] | null }

const FLAGS: ReadonlySet<string> = new Set<LayoutFlag>(['selected', 'folded', 'away'])
export const isLayoutFlag = (name: string | undefined): name is LayoutFlag => name !== undefined && FLAGS.has(name)

export const LAYOUT_FACTS: ReadonlyMap<string, LayoutFactDef> = new Map([
  ['selected', { of: ANY_THING, values: null }],
  ['folded', { of: ANY_THING, values: null }],
  ['away', { of: ['project'], values: null }],
  ['look', { of: ['session'], values: LOOKS }],
  ['level', { of: ['session'], values: ['1', '2', '3', '4', '5'] }],
])

export const LAYOUT_COLORS: ReadonlySet<string> = new Set([
  'ink',
  'ink-muted',
  'ink-faint',
  'ink-signal',
  'surface-raised',
  'surface-selected',
  'surface-hover',
  'line',
])

export const LAYOUT_ROOT = 'sidebar-layout'
export const STANDS_STILL = '--sl-still'
export const layoutTag = (name: LayoutElementName): string => `sl-${name}`
export const layoutClass = (name: string): string => `sl-${name}`
export const layoutFact = (fact: string): string => `data-sl-${fact}`
