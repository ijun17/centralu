import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMockPlatform } from '@cc/platform/mock'
import { describe, expect, it } from 'vitest'
import doc from '../../../../docs/design-system.md?raw'
import { PlatformProvider } from '../../../../packages/ui/src/app/PlatformProvider.js'
import { ENTRIES } from './entries.js'
import { section, useOf } from './entry.js'
import { EntryView } from './EntryView.js'

/** Each gallery entry drawn on the server, as the shared-looks test draws components (TokenPages.test.tsx says what that leaves out) */
// The components read the platform (a key's name), as on the page
const platform = createMockPlatform()
const html = (node: ReactNode) => renderToStaticMarkup(<PlatformProvider platform={platform}>{node}</PlatformProvider>)

describe.each(ENTRIES.map((e) => [e.name, e] as const))('the %s entry', (_, entry) => {
  it('draws without throwing: the matrix, the states, the props and every example', () => {
    expect(() => html(<EntryView entry={entry} />)).not.toThrow()
    for (const example of [...entry.do, ...entry.dont]) expect(html(example.draw())).not.toBe('')
  })

  it('declares the defaults the component has: the prop left out draws as the default does', () => {
    const { rows, columns } = entry
    if (rows.default !== null) expect(html(entry.draw({ row: rows.values.indexOf(rows.default) }))).toBe(html(entry.draw({})))
    if (columns?.default != null) expect(html(entry.draw({ column: columns.values.indexOf(columns.default) }))).toBe(html(entry.draw({})))
  })

  it('a state changes the drawing, so the states row shows something', () => {
    entry.states.forEach((state, s) => expect(html(entry.draw({ state: s })), state).not.toBe(html(entry.draw({}))))
  })

  it('is drawn by sections that exist, and design-system.md §11 says when to use it', () => {
    for (const ref of entry.rules) expect(section(doc, ref), ref).not.toBe('')
    expect(useOf(doc, entry.name)).not.toBeNull()
  })
})
