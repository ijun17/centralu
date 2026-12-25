import { oneLineText } from '../plain-line.js'
import { oneOf, quoted, type Faults } from './faults.js'
import type { LayoutCondition, LayoutElement, LayoutNode, LayoutTextPart } from './layout.js'
import { LAYOUT_ELEMENTS, LAYOUT_FACTS, LAYOUT_LIMITS, LAYOUT_LISTS, type LayoutElementDef, type LayoutThing } from './names.js'
import { isClassName } from './style.js'

type Open = {
  node: LayoutElement
  line: number
  thing: LayoutThing | null
  things: ReadonlySet<LayoutThing>
  row: LayoutElement | null
  scrolls: boolean
}
type Attribute = { name: string; value: string }

const TAG_START = /<(\/?)([a-zA-Z][\w-]*)/y
const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/y
const TAG_END = /\s*(\/?)>/y
const STYLE_END = '</style>'
const ATTRIBUTES: ReadonlySet<string> = new Set(['for', 'if', 'press', 'class'])
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['nbsp', '\u00a0'],
])
const IS_THING: ReadonlySet<string> = new Set(['project', 'session', 'miniapp'])

export type Markup = { nodes: LayoutNode[]; style: { text: string; at: number } | null; lists: ReadonlySet<string>; startedOnes: ReadonlySet<string> }

export function readMarkup(text: string, lineOf: (index: number) => number, faults: Faults): Markup {
  return new MarkupReader(text, lineOf, faults).read()
}

class MarkupReader {
  private at = 0
  private readonly nodes: LayoutNode[] = []
  private readonly open: Open[] = []
  private style: Markup['style'] = null
  private drawn = 0
  private inSessions = 0
  private readonly lists = new Set<string>()
  private readonly startedOnes = new Set<string>()
  private readonly holders = new Map<LayoutElement | null, Set<string>>()

  constructor(
    private readonly text: string,
    private readonly lineOf: (index: number) => number,
    private readonly faults: Faults,
  ) {}

  read(): Markup {
    while (this.at < this.text.length) {
      const next = this.text.indexOf('<', this.at)
      const end = next < 0 ? this.text.length : next
      if (end > this.at) this.ownText(this.text.slice(this.at, end), this.at)
      this.at = end
      if (next >= 0) this.tag()
    }
    for (const { node, line } of this.open) this.faults.add(line, `<${node.name}> is not closed.`)
    return { nodes: this.nodes, style: this.style, lists: this.lists, startedOnes: this.startedOnes }
  }

  private get place(): Open | undefined {
    return this.open.at(-1)
  }

  private get line(): number {
    return this.lineOf(this.at)
  }

  private tag(): void {
    if (this.text.startsWith('<!--', this.at)) return this.skipTo('-->', 'A <!-- is not closed with -->.')
    TAG_START.lastIndex = this.at
    const start = TAG_START.exec(this.text)
    if (!start) this.faults.overLimit(this.line, `${quoted(this.text.slice(this.at, this.at + 12))} starts no element. Write &lt; for the character itself.`)
    const line = this.line
    const name = start[2] ?? ''
    this.at = TAG_START.lastIndex
    const attributes = this.attributes(line)
    TAG_END.lastIndex = this.at
    const end = TAG_END.exec(this.text)
    if (!end) this.faults.overLimit(this.line, `<${name}> is not written as <${name} for="…" if="…" class="…">, every value in quotes.`)
    this.at = TAG_END.lastIndex
    if (start[1]) this.close(name, line)
    else if (name === 'style') this.styleBlock(line, attributes)
    else this.element(name, attributes, Boolean(end[1]), line)
  }

  private skipTo(end: string, missing: string): void {
    const found = this.text.indexOf(end, this.at)
    if (found < 0) this.faults.overLimit(this.line, missing)
    this.at = found + end.length
  }

  private attributes(line: number): Attribute[] {
    const found: Attribute[] = []
    ATTRIBUTE.lastIndex = this.at
    for (let hit = ATTRIBUTE.exec(this.text); hit; hit = ATTRIBUTE.exec(this.text)) {
      this.at = ATTRIBUTE.lastIndex
      const name = hit[1] ?? ''
      if (found.some((a) => a.name === name)) this.faults.add(line, `${name} is written twice.`)
      if (found.length >= LAYOUT_LIMITS.attributes) this.faults.overLimit(line, `An element has more than ${LAYOUT_LIMITS.attributes} attributes.`)
      found.push({ name, value: (hit[2] ?? hit[3] ?? '').trim() })
    }
    return found
  }

  private styleBlock(line: number, attributes: Attribute[]): void {
    if (attributes.length > 0) this.faults.add(line, '<style> takes no attribute.')
    if (this.style || this.open.length > 0) this.faults.add(line, 'A file has one <style>, outside every element.')
    const start = this.at
    this.skipTo(STYLE_END, '<style> is not closed.')
    this.style = { text: this.text.slice(start, this.at - STYLE_END.length), at: start }
  }

  private close(name: string, line: number): void {
    const place = this.place
    if (place?.node.name === name) {
      this.open.pop()
      return
    }
    const known = this.open.findLastIndex((o) => o.node.name === name)
    this.faults.add(line, known < 0 ? `</${name}> closes nothing.` : `</${name}> comes before <${place?.node.name}> of line ${place?.line} is closed.`)
    if (known >= 0) this.open.length = known
  }

  private element(name: string, attributes: Attribute[], closed: boolean, line: number): void {
    const def = LAYOUT_ELEMENTS.get(name)
    if (!def) return this.faults.overLimit(line, `<${name}> is no element of this format. Elements: ${oneOf(LAYOUT_ELEMENTS.keys())}.`)
    this.count(line)
    if (this.open.length >= LAYOUT_LIMITS.deep) this.faults.overLimit(line, `Elements stand more than ${LAYOUT_LIMITS.deep} deep.`)
    const problem = this.misplaced(def)
    if (problem) this.faults.add(line, problem)
    const node: LayoutElement = { kind: 'element', name: def.name, classes: [], list: null, when: null, pressFolds: false, inside: [] }
    this.put(node, line)
    if (def.kind === 'children') this.startedOnes.add(this.nearest('session')?.list ?? '')
    const around = this.place
    if (def.name === 'row') this.lists.add(this.open.findLast((o) => IS_THING.has(o.node.name))?.node.list ?? '')
    const thing = def.kind === 'thing' ? def.name : (around?.thing ?? null)
    const things = new Set(around?.things)
    if (def.kind === 'thing') things.add(def.name).add('project')
    this.readAttributes(node, def, attributes, line, thing)
    if (!closed) this.open.push({ node, line, thing, things, row: def.name === 'row' ? node : (around?.row ?? null), scrolls: def.name === 'scroll' || around?.scrolls === true })
  }

  private count(line: number): void {
    if (++this.drawn > LAYOUT_LIMITS.elements) this.faults.overLimit(line, `The file has more than ${LAYOUT_LIMITS.elements} elements and pieces of text.`)
    if (this.place?.things.has('session') && ++this.inSessions > LAYOUT_LIMITS.inSessions)
      this.faults.overLimit(line, `More than ${LAYOUT_LIMITS.inSessions} elements and pieces of text stand inside sessions. Each of them is drawn once for every session.`)
  }

  private put(node: LayoutNode, line: number): void {
    const place = this.place
    const holder = place && LAYOUT_ELEMENTS.get(place.node.name)
    if (place && holder && holder.kind !== 'box' && holder.kind !== 'thing') this.faults.add(line, `<${place.node.name}/> has nothing inside it: Centralu draws it.`)
    ;(place?.node.inside ?? this.nodes).push(node)
  }

  private misplaced(def: LayoutElementDef): string | null {
    const { thing, row, scrolls } = this.place ?? { thing: null, row: null, scrolls: false }
    const tag = `<${def.name}>`
    switch (def.kind) {
      case 'thing':
        return row ? `${tag} cannot stand inside a <row>.` : null
      case 'children':
        if (thing !== 'session' || row) return `${tag} stands in a <session>, beside its <row>.`
        return this.standsInLookList() ? `${tag} cannot stand in a list of one look: the sessions a session started are in these lists themselves.` : this.once(this.nearest('session'), def.name)
      case 'row part':
        if (!row) return `${tag} stands in a <row>.`
        return thing && def.standsFor.some((t) => t === thing) ? this.once(row, def.name) : `A ${thing}'s <row> has no ${tag}. It is for: ${oneOf(def.standsFor)}.`
      case 'ready part':
        return thing || row ? `${tag} stands outside every list and <row>.` : this.once(null, def.name)
      case 'box':
        if (def.name === 'row') return thing === null || row ? `${tag} stands in a <project>, <session> or <miniapp>, and not in another <row>.` : null
        if (def.name === 'fold') return thing === null || row ? `${tag} stands in a <project>, <session> or <miniapp>, beside its <row>.` : null
        if (def.name === 'scroll') return thing || scrolls ? `${tag} stands outside every list and every other <scroll>.` : this.once(null, def.name)
        return null
    }
  }

  private nearest(name: LayoutThing): LayoutElement | null {
    return this.open.findLast((o) => o.node.name === name)?.node ?? null
  }

  private standsInLookList(): boolean {
    return this.nearest('session')?.list?.startsWith('sessions.') ?? false
  }

  private once(holder: LayoutElement | null, name: string): string | null {
    const had = this.holders.get(holder) ?? new Set()
    this.holders.set(holder, had)
    if (had.has(name)) return `<${name}> stands only once in ${holder ? `a <${holder.name}>` : 'a file'}.`
    had.add(name)
    return null
  }

  private readAttributes(node: LayoutElement, def: LayoutElementDef, attributes: Attribute[], line: number, thing: LayoutThing | null): void {
    for (const { name } of attributes) {
      if (!ATTRIBUTES.has(name)) this.faults.add(line, `${quoted(name)} is no attribute of this format. Attributes: ${oneOf(ATTRIBUTES)}.`)
    }
    const valueOf = (name: string): string | undefined => attributes.find((a) => a.name === name)?.value
    this.readList(node, def, valueOf('for'), line)
    const when = valueOf('if')
    if (when !== undefined) node.when = this.condition(when, line, def)
    const press = valueOf('press')
    node.pressFolds = press === 'fold' && node.name === 'row' && thing === 'project'
    if (press !== undefined && !node.pressFolds) this.faults.add(line, 'press takes "fold", on a project\'s <row>.')
    const classes = valueOf('class')?.split(/\s+/).filter(Boolean) ?? []
    const wrong = classes.find((c) => !isClassName(c))
    if (wrong) this.faults.add(line, `${quoted(wrong)} is no class name: a letter, then letters, digits, - and _, at most 40.`)
    if (classes.length > LAYOUT_LIMITS.classes) this.faults.add(line, `An element has more than ${LAYOUT_LIMITS.classes} classes.`)
    node.classes = classes
  }

  private readList(node: LayoutElement, def: LayoutElementDef, name: string | undefined, line: number): void {
    if (def.kind !== 'thing') {
      if (name !== undefined) this.faults.add(line, `for stands on ${oneOf([...IS_THING].map((t) => `<${t}>`))}.`)
      return
    }
    const fits = [...LAYOUT_LISTS.values()].filter((l) => l.of === def.name)
    const list = name === undefined ? undefined : LAYOUT_LISTS.get(name)
    if (list?.of !== def.name) {
      this.faults.add(line, `<${def.name}> needs for="…" with one of: ${oneOf(fits.map((l) => l.name))}.`)
      return
    }
    const thing = this.place?.thing ?? null
    if (list.within !== thing) {
      const where = list.within ? `directly in a <${list.within}>` : 'outside every other list'
      this.faults.add(line, `for="${list.name}" stands ${where}.`)
    }
    node.list = list.name
  }

  private thingInReach(name: string | undefined, def: LayoutElementDef | null): LayoutThing | null {
    const things = this.place?.things ?? new Set<LayoutThing>()
    const reached = [...things, ...(def?.kind === 'thing' ? [def.name, 'project' as const] : [])]
    return reached.find((t) => t === name) ?? null
  }

  private condition(text: string, line: number, def: LayoutElementDef): LayoutCondition | null {
    const list = LAYOUT_LISTS.get(text)
    if (list && (list.within === null || this.thingInReach(list.within, def))) return { list: list.name }
    const [owner, fact, ...rest] = text.split('.')
    const of = this.thingInReach(owner, def)
    const facts = fact === undefined ? undefined : LAYOUT_FACTS.get(fact)
    if (of && rest.length === 0 && (fact === 'selected' || fact === 'away') && facts?.of.includes(of)) return { flag: fact, of }
    this.faults.add(line, `if="${text}" cannot be read here. It takes a list, or .selected or .away of what this element stands in.`)
    return null
  }

  private ownText(raw: string, at: number): void {
    if (/^\s*$/.test(raw)) return
    const line = this.lineOf(at + raw.search(/\S/))
    const parts: LayoutTextPart[] = []
    for (const piece of raw.split(/(\{[^{}]*\})/)) {
      if (!piece) continue
      this.count(line)
      if (piece.startsWith('{') && piece.endsWith('}')) parts.push(this.value(piece.slice(1, -1).trim(), line))
      else if (/[{}]/.test(piece)) this.faults.add(line, `A { or } stands alone. Values are written {session.name}.`)
      else parts.push(this.words(piece, line))
    }
    this.put({ kind: 'text', parts }, line)
  }

  private words(piece: string, line: number): string {
    if (piece.trim().length > LAYOUT_LIMITS.textPiece) this.faults.add(line, `A piece of text is longer than ${LAYOUT_LIMITS.textPiece} characters.`)
    const flat = oneLineText(`|${piece}|`).slice(1, -1)
    return flat.replace(/&(#?\w+);/g, (whole, name: string) => {
      const character = ENTITIES.get(name)
      if (character === undefined) this.faults.add(line, `${quoted(whole)} is not known here. Write the character itself, or &amp;, &lt;, &gt;, &quot;, &nbsp;.`)
      return character ?? ''
    })
  }

  private value(text: string, line: number): LayoutTextPart {
    const [owner, last] = [text.slice(0, text.lastIndexOf('.')), text.slice(text.lastIndexOf('.') + 1)]
    const list = LAYOUT_LISTS.get(owner)
    if (last === 'count' && list && (list.within === null || this.thingInReach(list.within, null))) return { count: list.name }
    const of = this.thingInReach(owner, null)
    if (last === 'name' && of) return { name: of }
    this.faults.add(line, `{${text}} cannot be read here. Values are {project.name}, {session.name} and {miniapp.name} inside their element, and {….count} of a list.`)
    return ''
  }
}
