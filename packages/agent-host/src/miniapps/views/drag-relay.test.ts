import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { APP_DRAG_NOTIFICATION, INTERNAL_DRAG_MIME } from '@cc/protocol'
import { DRAG_RELAY_SCRIPT, withDragRelay } from './drag-relay.js'
import { LINK_RELAY_SCRIPT } from './reports/report-scripts.js'

const TAG = `<script>${DRAG_RELAY_SCRIPT}</script>`

describe('the drag relay added to a view (#308)', () => {
  it('goes in before the last </body>, so it runs inside the page', () => {
    expect(withDragRelay('<!doctype html><html><body><p>a</p></body></html>')).toBe(`<!doctype html><html><body><p>a</p>${TAG}</body></html>`)
    expect(withDragRelay('<body><script>s = "</BODY>"</script></BODY>')).toBe(`<body><script>s = "</BODY>"</script>${TAG}</BODY>`)
  })

  it('goes at the very end of a document with no </body>, never before its doctype', () => {
    const html = '<!doctype html><p>board</p>'
    const out = withDragRelay(html)
    expect(out).toBe(`${html}${TAG}`)
    expect(out.startsWith('<!doctype html>')).toBe(true)
  })

  it('posts the shared notification, reading only the two standard types', () => {
    expect(DRAG_RELAY_SCRIPT).toContain(JSON.stringify(APP_DRAG_NOTIFICATION))
    expect(DRAG_RELAY_SCRIPT).toContain("'text/uri-list'")
    expect(DRAG_RELAY_SCRIPT).toContain("'text/plain'")
    expect(DRAG_RELAY_SCRIPT).not.toMatch(/=>|\bimport\b|\bexport\b/)
  })
})

describe.each([
  ['a mini app view', DRAG_RELAY_SCRIPT],
  ['a report', LINK_RELAY_SCRIPT],
])('the script of %s', (_, script) => {
  class Node {}
  class Element extends Node {
    constructor(readonly picture: boolean, readonly inside: Node | null = null) {
      super()
    }
    matches = () => this.picture
    querySelector = () => this.inside
  }
  class DocumentFragment extends Element {}
  const image = new Element(true)
  const plain = new Element(false)
  const around = new Element(false, image)
  const text = new Node()
  const words = new DocumentFragment(false)
  const wordsAndImage = new DocumentFragment(false, image)
  const mark = [INTERNAL_DRAG_MIME, '1']
  it.each([
    ['an image', image, null, [mark]],
    ['a link around an image', around, null, [mark]],
    ['a selection with an image in it', text, wordsAndImage, [mark, ['text/plain', 'picked words']]],
    ['a text link', plain, null, []],
    ['selected text', text, words, []],
    ['selected text pressed on a block with an image outside the selection', around, words, []],
  ])("a drag of %s: carries Centralu's mark before the page hears it only when it holds a picture, and a marked selection sets its words itself, since WebKit drops them (#2985)", (_what, pressed, selected, expected) => {
    const heard: { type: string; fn: (e: unknown) => void; capture: boolean }[] = []
    const target = { addEventListener: (type: string, fn: (e: unknown) => void, capture = false) => heard.push({ type, fn, capture }), parent: { postMessage: () => {} } }
    const getSelection = () => ({ isCollapsed: selected === null, containsNode: () => true, getRangeAt: () => ({ cloneContents: () => selected }), toString: () => 'picked words' })
    runInNewContext(script, { window: target, document: target, getSelection, Node, Element, DocumentFragment })
    const set: string[][] = []
    const drag = { target: pressed, defaultPrevented: false, dataTransfer: { getData: () => 'words', setData: (type: string, value: string) => set.push([type, value]) }, preventDefault: () => set.push(['prevented']) }
    const starts = heard.filter((h) => h.type === 'dragstart')
    for (const { fn } of starts) fn(drag)
    expect(set).toEqual(expected)
    expect(starts[0]).toMatchObject({ capture: true })
  })
})
