import { Faults, lineFinder, TooManyFaults, type LayoutFault } from './faults.js'
import type { SidebarLayout } from './layout.js'
import { readMarkup, type Markup } from './markup.js'
import { LAYOUT_LIMITS } from './limits.js'
import { readStyle } from './style.js'

export type LayoutReading = { ok: true; layout: SidebarLayout } | { ok: false; faults: LayoutFault[] }

export function readSidebarLayout(text: string): LayoutReading {
  if (text.length > LAYOUT_LIMITS.chars) return { ok: false, faults: [{ line: 1, reason: `The file is longer than ${LAYOUT_LIMITS.chars / 1024} KB.` }] }
  const faults = new Faults()
  const lineOf = lineFinder(text)
  try {
    const markup = readMarkup(text, lineOf, faults)
    const style = markup.style
    const css = style ? readStyle(style.text, (index) => lineOf(style.at + index), faults) : ''
    if (markup.nodes.length === 0) faults.add(1, 'The file draws nothing.')
    if (faults.list.length === 0) return { ok: true, layout: { nodes: markup.nodes, css, warnings: warnings(markup) } }
  } catch (e) {
    if (!(e instanceof TooManyFaults)) throw e
  }
  return { ok: false, faults: faults.list.sort((a, b) => a.line - b.line) }
}

export const layoutWithoutComments = (text: string): string =>
  text.replace(/<!--[\s\S]*?-->|<style\s*>[\s\S]*?<\/style>/g, (part) => (part.startsWith('<!--') ? '' : part.replace(/\/\*[\s\S]*?\*\//g, ' ')))

function warnings({ lists, startedOnes }: Markup): string[] {
  const missing = [
    ...(lists.has('project.sessions') ? [] : ['sessions of a project']),
    ...(startedOnes.has('project.sessions') ? [] : ['sessions another session started']),
    ...(lists.has('miniapp.sessions') ? [] : ['sessions of a mini app']),
  ]
  return (['waiting', 'stopped'] as const).flatMap((look) =>
    lists.has(`sessions.${look}`) || missing.length === 0 ? [] : [`The layout leaves out ${missing.join(', ')} that ${look === 'waiting' ? 'wait for the person' : 'stopped'}. sessions.${look} shows them all.`],
  )
}
