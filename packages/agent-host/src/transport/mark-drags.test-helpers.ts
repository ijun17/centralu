import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { INTERNAL_DRAG_MIME } from '@cc/protocol'

export function marksPictureDrags(page: string, script: string): void {
  describe(`the script of ${page}`, () => {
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
}
