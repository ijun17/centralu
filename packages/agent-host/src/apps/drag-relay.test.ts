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
  ['an app view', DRAG_RELAY_SCRIPT],
  ['a report', LINK_RELAY_SCRIPT],
])('the script of %s', (_, script) => {
  const image = { matches: () => true, querySelector: () => null }
  const around = { matches: () => false, querySelector: () => image }
  const plain = { matches: () => false, querySelector: () => null }
  const text = {}
  it.each([
    ['an image', image, null, true],
    ['a link around an image', around, null, true],
    ['a selection with an image in it', text, around, true],
    ['a text link', plain, null, false],
    ['selected text', text, plain, false],
    ['selected text pressed on a block with an image outside the selection', around, plain, false],
  ])("a drag of %s: carries Centralu's mark before the page hears it only when it holds a picture, since WebKit drops the words of a marked one (#2985)", (_what, pressed, selected, marked) => {
    const heard: { type: string; fn: (e: unknown) => void; capture: boolean }[] = []
    const target = { addEventListener: (type: string, fn: (e: unknown) => void, capture = false) => heard.push({ type, fn, capture }), parent: { postMessage: () => {} } }
    const getSelection = () => ({ isCollapsed: selected === null, containsNode: () => true, getRangeAt: () => ({ cloneContents: () => selected }) })
    runInNewContext(script, { window: target, document: target, getSelection })
    const set: string[][] = []
    const drag = { target: pressed, defaultPrevented: false, dataTransfer: { getData: () => 'words', setData: (type: string, value: string) => set.push([type, value]) }, preventDefault: () => set.push(['prevented']) }
    const starts = heard.filter((h) => h.type === 'dragstart')
    for (const { fn } of starts) fn(drag)
    expect(set).toEqual(marked ? [[INTERNAL_DRAG_MIME, '1']] : [])
    expect(starts[0]).toMatchObject({ capture: true })
  })
})
