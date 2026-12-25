import { HIDDEN_IN_TEXT } from '../plain-line.js'
import { Faults, lineFinder, TooManyFaults, type LayoutFault } from './faults.js'
import type { SidebarLayout } from './layout.js'
import { readMarkup, type Markup } from './markup.js'
import { LAYOUT_LIMITS } from './limits.js'
import { readStyle } from './style.js'

export type LayoutReading = { ok: true; layout: SidebarLayout } | { ok: false; faults: LayoutFault[] }

export function readSidebarLayout(file: string): LayoutReading {
  const text = layoutWithoutComments(file)
  if (text.length > LAYOUT_LIMITS.chars) return { ok: false, faults: [{ line: 1, reason: `The file is longer than ${LAYOUT_LIMITS.chars / 1024} KB.` }] }
  const faults = new Faults()
  const lineOf = lineFinder(text)
  try {
    refuseHidden(text, faults)
    const markup = readMarkup(text, lineOf, faults)
    const style = markup.style
    const css = style ? readStyle(style.text, (index) => lineOf(style.at + index), faults) : ''
    if (!markup.nodes.some((node) => node.kind === 'element')) faults.add(1, 'The file has no element.')
    if (faults.list.length === 0) return { ok: true, layout: { nodes: markup.nodes, css, warnings: warnings(markup) } }
  } catch (e) {
    if (!(e instanceof TooManyFaults)) throw e
  }
  return { ok: false, faults: faults.list.sort((a, b) => a.line - b.line) }
}

function refuseHidden(text: string, faults: Faults): void {
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const [hidden] = HIDDEN_IN_TEXT.exec(line.replaceAll('\t', ' ')) ?? []
    if (hidden) faults.add(i + 1, `The invisible character U+${hidden.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')} stands here. Leave it out.`)
  }
}

const MARKUP_COMMENT_OR_STYLE = /<!--[\s\S]*?(?:-->|$)|<style\s*>[\s\S]*?(?:<\/style>|$)/g
const STYLE_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/g

const spaceFor = (comment: string, end: string): string => (comment.endsWith(end) ? ` ${comment.replace(/[^\n]/g, '')}` : comment)

export function layoutWithoutComments(file: string): string {
  const text = file.replace(MARKUP_COMMENT_OR_STYLE, (part) =>
    part.startsWith('<!--') ? spaceFor(part, '-->') : part.replace(STYLE_COMMENT, (comment) => spaceFor(comment, '*/')),
  )
  return text === file ? text : layoutWithoutComments(text)
}

function warnings({ lists, startedOnes }: Markup): string[] {
  const missing = [
    ...(lists.has('project.sessions') ? [] : ['sessions of a project']),
    ...(startedOnes.has('project.sessions') && (startedOnes.has('miniapp.sessions') || !lists.has('miniapp.sessions')) ? [] : ['sessions another session started']),
    ...(lists.has('miniapp.sessions') ? [] : ['sessions of a mini app']),
  ]
  return (['waiting', 'stopped'] as const).flatMap((look) =>
    lists.has(`sessions.${look}`) || missing.length === 0 ? [] : [`The layout leaves out ${missing.join(', ')} that ${look === 'waiting' ? 'wait for the person' : 'stopped'}. sessions.${look} shows them all.`],
  )
}
