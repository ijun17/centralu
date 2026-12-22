import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { INTERNAL_DRAG_MIME } from '@cc/protocol/client'
import {
  appendPath,
  hasDragFiles,
  hasDragPath,
  isFileDrag,
  isOsFileDrag,
  markInternalDrags,
  PATH_MIME,
} from './dragPath.js'
import { isOutsideLink } from '../session/dragLink.js'
import { APP_MIME, PANEL_MIME, PROJECT_MIME, SESSION_MIME } from '../sidebar/reorder.js'
import { PANEL_TAB_MIME } from '../../store/panelLayout.js'

describe('appendPath', () => {
  it('attaches directly to an empty composer', () => {
    expect(appendPath('', 'src/a.ts')).toBe('@src/a.ts ')
  })

  it('inserts a space after existing text — running together with the preceding word would stop it from being a path', () => {
    expect(appendPath('take a look at this', 'src/a.ts')).toBe('take a look at this @src/a.ts ')
  })

  it('does not add another space if it already ends in whitespace', () => {
    expect(appendPath('take a look at this ', 'src/a.ts')).toBe('take a look at this @src/a.ts ')
    expect(appendPath('line break\n', 'src/a.ts')).toBe('line break\n@src/a.ts ')
  })

  it('chains together across multiple drops', () => {
    const one = appendPath('', 'a.ts')
    expect(appendPath(one, 'b.ts')).toBe('@a.ts @b.ts ')
  })

  it('leaves a trailing space — typing must be able to continue right after the drop', () => {
    expect(appendPath('', 'a.ts').endsWith(' ')).toBe(true)
  })
})

describe('what is being dragged', () => {
  const dt = (types: string[]) => ({ types }) as unknown as DataTransfer

  it('recognizes something dragged from the tree by our own MIME type', () => {
    expect(hasDragPath(dt([PATH_MIME, 'text/plain']))).toBe(true)
    expect(hasDragFiles(dt([PATH_MIME, 'text/plain']))).toBe(false)
  })

  it('recognizes a file dragged from the OS by Files', () => {
    expect(hasDragFiles(dt(['Files']))).toBe(true)
    expect(hasDragPath(dt(['Files']))).toBe(false)
  })

  it('accepts neither when it is neither (e.g. dragging selected text)', () => {
    expect(hasDragPath(dt(['text/plain']))).toBe(false)
    expect(hasDragFiles(dt(['text/plain']))).toBe(false)
  })
})

describe('is this a drag the panel should accept', () => {
  it('accepts a file dragged from the OS', () => {
    expect(isFileDrag(['Files'])).toBe(true)
  })

  it('also accepts a path dragged from the tree — it goes into the sentence rather than becoming an attachment, but the spot that answers it is the same', () => {
    expect(isFileDrag([PATH_MIME, 'text/plain'])).toBe(true)
  })

  it('lets reordering pass through — that drop has its own separate owner', () => {
    expect(isFileDrag([SESSION_MIME])).toBe(false)
    expect(isFileDrag([PROJECT_MIME])).toBe(false)
  })

  it('does not accept an unrecognized drag (e.g. dragging selected text)', () => {
    expect(isFileDrag(['text/plain'])).toBe(false)
    expect(isFileDrag([])).toBe(false)
  })

  it('accepts it as a file even with other types riding along — the OS carries text/uri-list alongside it', () => {
    expect(isFileDrag(['Files', 'text/uri-list', 'text/plain'])).toBe(true)
  })
})

describe('a drag that started inside the app is never a file from the OS', () => {
  const dt = (types: string[]) => ({ types }) as unknown as DataTransfer

  it('does not take a session, panel, project, panel tab or app drag for a file, even with Files riding along', () => {
    for (const own of [SESSION_MIME, PANEL_MIME, PROJECT_MIME, PANEL_TAB_MIME, APP_MIME]) {
      const types = [own, 'Files']
      expect(isFileDrag(types), own).toBe(false)
      expect(isOsFileDrag(types), own).toBe(false)
      expect(hasDragFiles(dt(types)), own).toBe(false)
    }
  })

  it('does not take a marked drag for a file — a drag no handler of ours sets a type on, such as an image', () => {
    expect(isFileDrag([INTERNAL_DRAG_MIME, 'text/plain', 'Files'])).toBe(false)
    expect(hasDragFiles(dt([INTERNAL_DRAG_MIME, 'Files']))).toBe(false)
  })

  it('still takes a plain OS file, and a file-tree path even though that started inside the app', () => {
    expect(isFileDrag(['Files'])).toBe(true)
    expect(isOsFileDrag(['Files'])).toBe(true)
    expect(isFileDrag([PATH_MIME, INTERNAL_DRAG_MIME, 'text/plain'])).toBe(true)
  })

  it('marks a picture dragged in the window, leaves a dragged link its address, and takes neither a link of its own nor a file left on the drag for one from outside until the drag is over (#2985)', () => {
    class Node {}
    class Element extends Node {
      constructor(readonly picture: boolean) {
        super()
      }
      matches = () => this.picture
      querySelector = () => null
    }
    vi.stubGlobal('Node', Node)
    vi.stubGlobal('Element', Element)
    vi.stubGlobal('DocumentFragment', class extends Node {})
    vi.stubGlobal('getSelection', () => null)
    onTestFinished(() => void vi.unstubAllGlobals())
    const heard = new Map<string, (e: unknown) => void>()
    const win = {
      addEventListener: (type: string, fn: (e: unknown) => void, o: { capture: boolean }) => o.capture && heard.set(type, fn),
      removeEventListener: (type: string, fn: (e: unknown) => void) => heard.get(type) === fn && heard.delete(type),
    } as unknown as Window
    const stop = markInternalDrags(win)
    const start = (picture: boolean) => {
      const types: string[] = []
      heard.get('dragstart')!({ target: new Element(picture), dataTransfer: { setData: (t: string) => types.push(t) } })
      return types
    }
    const link = ['text/uri-list', 'text/plain']

    expect(start(true)).toEqual([INTERNAL_DRAG_MIME])
    expect(start(false)).toEqual([])
    expect(isOutsideLink(link)).toBe(false)
    expect(isOsFileDrag(['Files', ...link])).toBe(false)
    heard.get('mousemove')!({ buttons: 0, movementX: 0, movementY: 0 })
    expect(isOutsideLink(link)).toBe(false)
    heard.get('dragend')!({})
    expect(isOutsideLink(link)).toBe(true)
    expect(isOsFileDrag(['Files', ...link])).toBe(true)

    start(false)
    heard.get('mousemove')!({ buttons: 0, movementX: 3, movementY: 0 })
    expect(isOutsideLink(link), 'a drag whose source left the page ends without dragend').toBe(true)

    stop()
    expect(heard.size).toBe(0)
  })
})
