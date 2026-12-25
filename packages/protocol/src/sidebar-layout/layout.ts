import type { LayoutElementName, LayoutFlag, LayoutList, LayoutThing } from './names.js'

export type LayoutTextPart = string | { name: LayoutThing } | { count: LayoutList }
export type LayoutCondition = { list: LayoutList } | { flag: LayoutFlag; of: LayoutThing }
export type LayoutElement = {
  kind: 'element'
  name: LayoutElementName
  classes: readonly string[]
  list: LayoutList | null
  when: LayoutCondition | null
  pressFolds: boolean
  holdsList: boolean
  inside: LayoutNode[]
}
export type LayoutNode = { kind: 'text'; parts: LayoutTextPart[] } | LayoutElement
export type SidebarLayout = { nodes: LayoutNode[]; css: string; warnings: string[] }
