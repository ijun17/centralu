import { useSyncExternalStore, type RefObject } from 'react'
import type { PageTemplate } from '@cc/protocol/client'
import { PLACE, build, type Built } from './build.js'
import { settlePlaces } from './places.js'

export const PAGE_LAYER = 'centralu-page'

type Template = Built & { for: string }
type Hole = { node: Text | Attr; text: string }
type Worn = { from: Template; layers: HTMLElement[]; holes: Hole[] }

const HIDDEN_IN_PLACE = 'display: block; position: absolute; width: 0; height: 0; overflow: hidden; visibility: hidden'
const HOLE = /\{\{\s*([\w-]+)\s*\}\}/g
const worn = new Map<Element, Worn>()
const madeFrom = new WeakMap<Element, Template>()
const leftOut = new WeakSet<Element>()
const asking = new Set<() => void>()
let templates: Template[] = []
let watch: MutationObserver | null = null

const hear = (told: () => void) => {
  asking.add(told)
  return () => void asking.delete(told)
}

export const useOurs = (part: RefObject<Element | null>): boolean => useSyncExternalStore(hear, () => !part.current || !leftOut.has(part.current))

const canBeRead = (selector: string): boolean => {
  try {
    return document.createDocumentFragment().querySelector(selector) === null
  } catch {
    return false
  }
}

function layerOf(content: DocumentFragment, side: 'before' | 'after', from: Template): HTMLElement {
  const layer = document.createElement(PAGE_LAYER)
  layer.slot = side
  layer.style.display = 'contents'
  layer.append(document.importNode(content, true))
  madeFrom.set(layer, from)
  return layer
}

function holesIn(layer: Element): Hole[] {
  const holes: Hole[] = []
  const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let at = walk.nextNode(); at; at = walk.nextNode()) {
    for (const node of at instanceof Element ? at.attributes : at instanceof Text ? [at] : []) if (node.nodeValue?.includes('{{')) holes.push({ node, text: node.nodeValue })
  }
  return holes
}

function showOurs(part: Element, ours: Built['ours']): void {
  const root = part.shadowRoot ?? part.attachShadow({ mode: 'open' })
  const slots = ours === 'left out' ? ['before', 'after'] : ['before', '', 'after']
  root.replaceChildren(
    ...slots.map((name) => {
      const slot = document.createElement('slot')
      slot.name = name
      if (!name && ours === 'hidden') slot.style.cssText = HIDDEN_IN_PLACE
      return slot
    }),
  )
  if (ours === 'left out') leftOut.add(part)
  else leftOut.delete(part)
}

function putOn(part: Element, from: Template): void {
  const layers = [layerOf(from.before, 'before', from), layerOf(from.after, 'after', from)].filter((layer) => layer.hasChildNodes())
  worn.set(part, { from, layers, holes: layers.flatMap(holesIn) })
}

const canWear = ({ localName }: Element): boolean => localName.includes('-') && localName !== PAGE_LAYER && localName !== PLACE

const standsInItself = (part: Element, from: Template): boolean => {
  for (let layer = part.closest(PAGE_LAYER); layer; layer = layer.parentElement?.closest(PAGE_LAYER) ?? null) if (madeFrom.get(layer) === from) return true
  return false
}

function wanted(): Map<Element, Template> {
  const now = new Map<Element, Template>()
  for (const from of templates) for (const part of document.querySelectorAll(from.for)) if (canWear(part) && !standsInItself(part, from)) now.set(part, from)
  return now
}

function settle(): void {
  const now = wanted()
  const over: HTMLElement[] = []
  const changed: Element[] = []
  for (const [part, { from, layers }] of worn) {
    if (now.get(part) === from) continue
    over.push(...layers)
    worn.delete(part)
    changed.push(part)
  }
  for (const [part, from] of now) {
    if (worn.has(part)) continue
    putOn(part, from)
    changed.push(part)
  }
  for (const [part, { layers, holes }] of worn) {
    for (const layer of layers) if (layer.parentNode !== part) part.append(layer)
    for (const { node, text } of holes) {
      const filled = text.replace(HOLE, (_, name: string) => part.closest(`[${name}]`)?.getAttribute(name) ?? '')
      if (node.nodeValue !== filled) node.nodeValue = filled
    }
  }
  settlePlaces([...worn.values()].flatMap(({ layers }) => layers))
  for (const layer of over) layer.remove()
  const were = changed.filter((part) => leftOut.has(part))
  for (const part of changed) showOurs(part, worn.get(part)?.from.ours ?? 'stands')
  watch?.takeRecords()
  if (were.length || changed.some((part) => leftOut.has(part))) for (const told of [...asking]) told()
}

export function wearTemplates(next: readonly PageTemplate[]): void {
  if (next.length === 0 && templates.length === 0) return
  watch?.disconnect()
  watch = null
  templates = next.filter((t) => canBeRead(t.for)).map((t) => ({ for: t.for, ...build(t.text) }))
  if (templates.length) {
    const facts = next.flatMap((t) => [...t.for.matchAll(/\[\s*([\w-]+)/g), ...t.text.matchAll(HOLE)].map(([, name = '']) => name))
    watch = new MutationObserver(settle)
    watch.observe(document.body, { childList: true, subtree: true, ...(facts.length && { attributeFilter: [...new Set(facts)] }) })
  }
  settle()
}
