import { act, createElement, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Virtualizer } from '@tanstack/react-virtual'
import { useStore, type ChatItem } from '../../../store/store.js'
import { useChatScroll } from './useChatScroll.js'

class Scroller {
  clientHeight = 500
  scrollHeight = 0
  style: { setProperty(name: string, value: string): void } = { setProperty: () => {} }
  private top = 0
  get scrollTop() {
    return this.top
  }
  set scrollTop(v: number) {
    this.top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight))
  }
  get bottom() {
    return this.scrollHeight - this.clientHeight
  }
  querySelectorAll() {
    return []
  }
  contains() {
    return false
  }
}

const ROW = 100
const rows = (from: number, n: number): ChatItem[] =>
  Array.from({ length: n }, (_, i) => ({ kind: 'assistant', seq: from + i, storedSeq: from + i, text: `L${from + i}` }))

function virtualizerFor(chat: ChatItem[], grown: number) {
  const measurementsCache = chat.map((_, i) => ({ index: i, start: i * ROW, size: ROW, end: (i + 1) * ROW, key: i, lane: 0 }))
  return { measurementsCache, getTotalSize: () => chat.length * ROW + grown } as unknown as Virtualizer<HTMLDivElement, Element>
}

let frames: Map<number, FrameRequestCallback>
let nextFrame: number
let root: Root
let scroller: Scroller
let view: ReturnType<typeof useChatScroll>
let painted: { top: number; settling: boolean }[]

function runFrames(n = 60) {
  for (let i = 0; i < n && frames.size; i++) {
    act(() => {
      for (const id of [...frames.keys()]) {
        const due = frames.get(id)
        frames.delete(id)
        due?.(performance.now())
      }
    })
  }
}

type Hit = { seq: number; at: number }

function Probe(props: { sessionId: string; chat: ChatItem[]; grown: number; hit: Hit | null }) {
  const scrollRef = useRef(scroller as unknown as HTMLDivElement)
  const stickToBottom = useRef(true)
  view = useChatScroll({
    sessionId: props.sessionId,
    scrollRef,
    chat: props.chat,
    virtualizer: virtualizerFor(props.chat, props.grown),
    stickToBottom,
    searchTarget: props.hit,
    syncSticky: () => {},
    scheduleStickyOverlap: { current: () => {} },
    pending: null,
    proposals: 0,
    working: false,
  })
  useLayoutEffect(() => void painted.push({ top: scroller.scrollTop, settling: view.settling }))
  return null
}

function show(sessionId: string, chat: ChatItem[], grown = 0, hit: Hit | null = null) {
  scroller.scrollHeight = chat.length * ROW + grown
  act(() => {
    useStore.setState({ chat: { [sessionId]: chat } })
    root.render(createElement(Probe, { sessionId, chat, grown, hit }))
  })
}

let resized: () => void
let heard: Map<string, (e: { buttons: number }) => void>

function pointer(type: string, buttons = 0) {
  act(() => heard.get(type)!({ buttons }))
}

function resizeTo(height: number) {
  scroller.clientHeight = height
  scroller.scrollTop += 0
  act(() => resized())
}

function wheelTo(top: number) {
  act(() => {
    view.endLanding()
    view.noteInput()
    scroller.scrollTop = top
    view.onScroll()
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  frames = new Map()
  nextFrame = 0
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => {
    frames.set(++nextFrame, f)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  heard = new Map()
  vi.stubGlobal('window', { addEventListener: (type: string, tell: () => void) => heard.set(type, tell), removeEventListener() {} })
  vi.stubGlobal('getComputedStyle', () => ({ paddingBottom: '0px' }))
  vi.stubGlobal('ResizeObserver', class {
    constructor(tell: () => void) {
      resized = tell
    }
    observe() {}
    disconnect() {}
  })
  const doc = { addEventListener() {}, removeEventListener() {}, defaultView: { document: { activeElement: null }, HTMLIFrameElement: class {} } }
  root = createRoot({
    nodeType: 1, tagName: 'DIV', nodeName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc,
    addEventListener() {}, removeEventListener() {}, textContent: '',
  } as unknown as Element)
  scroller = new Scroller()
  painted = []
  useStore.setState({ stickToBottom: {}, scrollAnchor: {} })
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('landing when a conversation opens', () => {
  it('lands at the bottom and shows the view once it is there', () => {
    show('s1', rows(1, 20))
    expect(view.settling).toBe(true)
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
    expect(view.settling).toBe(false)
  })

  it('keeps landing while the rows measure taller than guessed, until the bottom stops moving', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames(1)
    scroller.scrollHeight += 700
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('a wheel during the landing ends it: the view stays where the person put it', () => {
    show('s1', rows(1, 20))
    runFrames(1)
    wheelTo(300)
    runFrames()
    expect(scroller.scrollTop).toBe(300)
    expect(view.settling).toBe(false)
  })

  it('a view moved up as the rows measure taller stays there, its scroll event coming after them (#3148)', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames(2)
    scroller.scrollTop = 0
    show('s1', chat, 700)
    act(() => view.onScroll())
    runFrames()
    show('s1', chat, 1000)
    runFrames()
    expect(scroller.scrollTop).toBe(0)
  })

  it('a landing ended by a view moved up tells the store that the end is no longer followed (#3151)', () => {
    show('s1', rows(1, 20))
    runFrames(2)
    scroller.scrollTop = 0
    act(() => view.onScroll())
    runFrames()
    expect(useStore.getState().stickToBottom['s1']).toBe(false)
  })
})

describe('landing on a search hit', () => {
  it('a hit opened while the conversation still lands at its end holds its row to the last frame', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames(3)
    show('s1', chat, 0, { seq: 5, at: 1 })
    runFrames(5)
    expect(scroller.scrollTop).toBe(200)
    scroller.scrollTop = 0
    runFrames(1)
    expect(scroller.scrollTop).toBe(200)
  })

  it('a hit opened as new rows come is not painted at the end first (#3256)', () => {
    show('s1', rows(1, 20))
    runFrames()
    const before = scroller.scrollTop
    painted = []
    show('s1', rows(1, 25), 0, { seq: 5, at: 1 })
    expect(painted[0]!.top).toBe(before)
    runFrames()
    expect(scroller.scrollTop).toBe(200)
  })
})

describe('following the bottom', () => {
  it('follows new rows while the view is at the bottom', () => {
    show('s1', rows(1, 20))
    runFrames()
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('is at the end already when new rows are painted, not one frame later (#3256)', () => {
    show('s1', rows(1, 20))
    runFrames()
    painted = []
    show('s1', rows(1, 25))
    expect(painted[0]).toEqual({ top: scroller.bottom, settling: false })
  })

  it('follows a streaming answer that grows its last row without adding one', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames()
    show('s1', chat, 450)
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('never pulls a person who scrolled up back down when content arrives', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(300)
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(300)
  })

  it('lets go when the person moved the view up just before its scroll event, as content grows', () => {
    show('s1', rows(1, 20))
    runFrames()
    act(() => {
      view.noteInput()
      scroller.scrollTop = 300
    })
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(300)
  })

  it('stays let go when the scroll event comes after the content that grew', () => {
    show('s1', rows(1, 20))
    runFrames()
    const near = scroller.scrollTop - 40
    act(() => {
      view.noteInput()
      scroller.scrollTop = near
    })
    show('s1', rows(1, 20), 20)
    act(() => view.onScroll())
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(near)
  })

  it('keeps following through a drop nobody made (the browser clamping while rows measure)', () => {
    show('s1', rows(1, 20))
    runFrames()
    act(() => {
      scroller.scrollTop = 300
    })
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('follows again once the person scrolls back to the bottom', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(300)
    wheelTo(scroller.bottom)
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })
})

describe('the oldest rows are cut while the person holds the pointer at the end (#2792)', () => {
  it('goes on following when the conversation was still landing as the pointer came down', () => {
    const measure = (n: number, height: number) => {
      scroller.scrollHeight = height
      scroller.scrollTop += 0
      show('s1', rows(1, n), height - n * ROW)
    }
    measure(95, 5454)
    runFrames(2)
    measure(95, 4868)
    act(() => {
      view.endLanding()
      view.noteInput()
    })
    view.held.current = true
    measure(155, 6134)
    measure(105, 4465)
    measure(105, 4928)
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })
})

describe('a press in the conversation (#3203)', () => {
  let above: number
  let connected: boolean
  const button = {
    get isConnected() {
      return connected
    },
    getBoundingClientRect: () => ({ top: above - scroller.scrollTop }),
  } as unknown as Element
  const press = () => act(() => view.press(button))
  const onScreen = () => above - scroller.scrollTop

  function pressedAtTheEnd() {
    show('s1', rows(1, 20))
    runFrames()
    above = 1900
    connected = true
    press()
    return onScreen()
  }

  it.each([
    ['is let go', 'pointerup'],
    ['opens a menu that takes the release', 'contextmenu'],
    ['was let go where no one heard it, and moves', 'pointermove'],
  ])('keeps its place on the screen while rows below it and the message box grow, and the end is back once it %s', (_, event) => {
    const place = pressedAtTheEnd()
    show('s1', rows(1, 25))
    resizeTo(400)
    pointer('pointermove', 1)
    runFrames()
    expect(onScreen()).toBe(place)
    pointer(event)
    expect(onScreen()).toBe(place)
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('keeps its place while rows above it grow, grow again and shrink, and is not taken for a person who scrolled up', () => {
    const place = pressedAtTheEnd()
    for (const [n, grown] of [[25, 70], [30, 200], [35, -40], [40, -40]] as const) {
      above = 1900 + grown
      show('s1', rows(1, n), grown)
      runFrames()
      expect(onScreen()).toBe(place)
    }
    pointer('pointerup')
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('takes the browser’s own scroll anchoring off until it ends', () => {
    const set: string[] = []
    scroller.style.setProperty = (_: string, value: string) => void set.push(value)
    pressedAtTheEnd()
    act(() => view.noteInput())
    expect(set.at(-1)).toBe('none')
    pointer('pointerup')
    expect(set.at(-1)).toBe('')
  })

  it('that begins just after new rows were followed keeps its place too', () => {
    pressedAtTheEnd()
    pointer('pointerup')
    show('s1', rows(1, 25))
    press()
    const place = onScreen()
    scroller.scrollHeight += 50
    runFrames()
    expect(onScreen()).toBe(place)
    pointer('pointerup')
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('whose button left the page moves nothing', () => {
    pressedAtTheEnd()
    const { scrollTop } = scroller
    connected = false
    above = 0
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scrollTop)
  })

  it('ends with its session: the next one follows its own end', () => {
    pressedAtTheEnd()
    show('s2', rows(1, 30))
    runFrames()
    show('s2', rows(1, 35))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('that moved the view up is not pulled back to the end', () => {
    pressedAtTheEnd()
    show('s1', rows(1, 25))
    scroller.scrollTop = 300
    act(() => view.onScroll())
    pointer('pointerup')
    runFrames()
    expect(scroller.scrollTop).toBe(300)
  })

  it('with nothing new under it moves nothing when it ends, also after a press that had', () => {
    pressedAtTheEnd()
    show('s1', rows(1, 25))
    pointer('pointerup')
    runFrames()
    press()
    const { scrollTop } = scroller
    scroller.scrollHeight += 50
    pointer('pointerup')
    runFrames()
    expect(scroller.scrollTop).toBe(scrollTop)
  })
})

describe('the message box changes its height', () => {
  it('the end stays in view, also right after a mail was folded', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames()
    resizeTo(400)
    expect(scroller.scrollTop).toBe(scroller.bottom)
    act(() => view.letGo())
    show('s1', chat, 300)
    act(() => view.followOnceFolded())
    show('s1', chat)
    resizeTo(300)
    expect(scroller.scrollTop).toBe(scroller.bottom)
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('the end is still followed when the box gets shorter just after a click or a wheel at the end', () => {
    show('s1', rows(1, 20))
    runFrames()
    resizeTo(400)
    act(() => view.noteInput())
    resizeTo(500)
    act(() => view.onScroll())
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('a reader who just began to scroll up, or reads further up, is not pulled back', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(scroller.bottom - 40)
    const near = scroller.scrollTop
    resizeTo(400)
    expect(scroller.scrollTop).toBe(near)
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_000)
    resizeTo(390)
    expect(scroller.scrollTop).toBe(near)
    wheelTo(300)
    resizeTo(400)
    expect(scroller.scrollTop).toBe(300)
  })
})

describe('after a press that opens or closes something', () => {
  it('a late scroll event of the place let go of does not follow again', () => {
    show('s1', rows(1, 20))
    runFrames()
    act(() => {
      view.letGo()
      view.onScroll()
    })
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(20 * ROW - scroller.clientHeight)
  })

  it('a run closed before its opened rows are measured gives the place back, for their height is no new text (#3099)', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames()
    wheelTo(scroller.bottom - 60)
    const place = scroller.scrollTop
    act(() => view.letGo())
    show('s1', chat, 100)
    act(() => view.followOnceFolded())
    show('s1', chat, 140)
    expect(scroller.scrollTop).toBe(place)
    show('s1', chat)
    expect(scroller.scrollTop).toBe(place)
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('a tool run closed at the end follows again', () => {
    const chat = rows(1, 20)
    show('s1', chat, 600)
    runFrames()
    act(() => view.letGo())
    scroller.scrollHeight -= 600
    scroller.scrollTop = scroller.bottom
    show('s1', chat)
    act(() => view.onScroll())
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })
})

describe('returning to the row left behind', () => {
  it('leaving a conversation read halfway up keeps the row being read, and coming back returns to it', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames()
    wheelTo(1234)

    show('s2', rows(101, 20))
    expect(useStore.getState().stickToBottom['s1']).toBe(false)
    expect(useStore.getState().scrollAnchor['s1']).toEqual({ seq: 13, offset: 34 })
    runFrames()

    show('s1', chat)
    runFrames()
    expect(scroller.scrollTop).toBe(1234)
  })

  it('returns to the same row when older pages were prepended above it meanwhile', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(1234)
    show('s2', rows(101, 20))
    runFrames()

    show('s1', [...rows(-9, 10), ...rows(1, 20)])
    runFrames()
    expect(scroller.scrollTop).toBe(1234 + 10 * ROW)
  })

  it('leaving at the bottom forgets the row left before, and coming back lands at the new bottom', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(1234)
    show('s2', rows(101, 20))
    runFrames()
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(scroller.bottom)

    show('s2', rows(101, 20))
    expect(useStore.getState().stickToBottom['s1']).toBeUndefined()
    expect(useStore.getState().scrollAnchor['s1']).toBeUndefined()
    runFrames()

    show('s1', rows(1, 30))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('the next session does not inherit the previous one\'s position', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(300)
    show('s2', rows(101, 20))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })
})
