import { factsOfPlaced, isFact, placedNames } from './names.js'

export const PLACE = 'centralu-place'
export const COMMANDS = ['open', 'send', 'stop', 'archive', 'start', 'press'] as const

export type Ours = 'stands' | 'hidden' | 'left out'
export type Built = { before: DocumentFragment; after: DocumentFragment; ours: Ours; leftOut: { at: number; says: string }[] }

const SVG = 'http://www.w3.org/2000/svg'
const words = (list: string): ReadonlySet<string> => new Set(list.split(' '))
const HTML_ELEMENTS = words(
  'article aside b bdi blockquote br button caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark meter nav ol p pre progress q s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr',
)
const SVG_ELEMENTS = words('svg g defs title path circle ellipse line polyline polygon rect text tspan linearGradient radialGradient stop clipPath mask')
const ATTRIBUTES = /^(class|id|title|lang|dir|role|hidden|open|tabindex|datetime|value|min|max|low|high|optimum|start|reversed|colspan|rowspan|scope|span|alt|width|height|aria-[a-z]+)$/
const SVG_ATTRIBUTES = /^(viewBox|preserveAspectRatio|d|[cdrf]?[xyr]|[xy][12]|points|fill|stroke|color|transform|opacity|offset|pathLength|mask|gradient[A-Z]\w+|(?:fill|stroke|stop|clip|font|text|dominant|letter)-[a-z-]+)$/

function whyNot(tag: string, name: string, value: string): string | null {
  const on = `${name} on <${tag}>`
  if (name.startsWith('on')) return `${on} is left out. A page holds no code in this Centralu.`
  const open = value.includes('{{')
  if (name === 'style') return open ? `${on} cannot hold {{…}}. Put the fact in an attribute, and style that.` : null
  if (name === 'src') return tag === 'img' && /^data:image\//i.test(value) && !open ? null : `${on} is left out. A picture stands in the page itself: src="data:image/…".`
  if (name === 'command') return tag === 'button' && COMMANDS.some((known) => known === value) ? null : `command="${value}" does nothing. On a button there are: ${COMMANDS.join(', ')}.`
  return ATTRIBUTES.test(name) || isFact(name) ? null : `${on} is left out.`
}

export function build(text: string): Built {
  const before = document.createDocumentFragment()
  const after = document.createDocumentFragment()
  const leftOut: Built['leftOut'] = []
  const lower = text.toLowerCase()
  let ours: Ours = 'left out'
  let at = 0

  const element = (from: Element, top: boolean): Node | null => {
    const tag = from.localName
    const found = lower.indexOf(`<${tag.toLowerCase()}`, at)
    if (found !== -1) at = found + 1
    const say = (says: string) => void leftOut.push({ at: Math.max(0, at - 1), says })
    if (tag === 'slot') {
      if (ours !== 'left out') say('<slot> stands here twice. Ours stands at the first.')
      else if (!top) say('<slot> stands inside another element. Yours can stand before and after ours, not around it, so ours stands before that element.')
      if (ours === 'left out') ours = from.hasAttribute('hidden') ? 'hidden' : 'stands'
      return null
    }
    const svg = from.namespaceURI === SVG
    const facts = factsOfPlaced(tag)
    if (!facts && !(svg ? SVG_ELEMENTS : HTML_ELEMENTS).has(tag)) {
      say(`<${tag}> is left out. ${tag === 'script' ? 'A page holds no code in this Centralu.' : tag.includes('-') ? `Of ours these can stand in a template: ${placedNames()}.` : 'It is not among the elements a template can hold.'}`)
      return null
    }
    const made = svg ? document.createElementNS(SVG, tag) : document.createElement(facts ? PLACE : tag)
    if (facts) made.setAttribute('part', tag)
    if (tag === 'button') made.setAttribute('type', 'button')
    for (const { name, value } of from.attributes) {
      if (tag === 'button' && name === 'type') continue
      const why = svg && SVG_ATTRIBUTES.test(name) ? null : facts && isFact(name) && !facts.includes(name) ? `<${tag}> takes no ${name}. It takes: ${facts.join(', ') || 'none'}.` : whyNot(tag, name, value)
      if (why) say(why)
      else made.setAttribute(name, value)
    }
    if (!facts) fill(from, made, false)
    return made
  }
  const fill = (from: Node, into: Node, top: boolean): void => {
    for (const child of from.childNodes) {
      const made = child instanceof Text ? document.createTextNode(child.data) : child instanceof Element ? element(child, top) : null
      if (made) (top && ours !== 'left out' ? after : into).appendChild(made)
    }
  }
  const [holder] = new DOMParser().parseFromString(`<template>${text}`, 'text/html').getElementsByTagName('template')
  if (holder) fill(holder.content, before, true)
  return { before, after, ours, leftOut }
}
