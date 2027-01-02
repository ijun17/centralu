import { act, createElement, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Virtualizer } from '@tanstack/react-virtual'
import { useStore, type ChatItem } from '../../../store/store.js'
import { useChatScroll } from './useChatScroll.js'
import { INPUT_GRACE_MS, trackEnd } from '../scroll.js'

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
  firstElementChild = {}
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
let shown: string | null
const scrollRef: { current: HTMLDivElement | null } = { current: null }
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
  const [end] = useState(trackEnd)
  view = useChatScroll({
    sessionId: props.sessionId,
    scrollRef,
    chat: props.chat,
    virtualizer: virtualizerFor(props.chat, props.grown),
    end,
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
  if (shown !== null && shown !== sessionId) scroller = Object.assign(new Scroller(), { style: scroller.style })
  shown = sessionId
  scrollRef.current = scroller as unknown as HTMLDivElement
  scroller.scrollHeight = chat.length * ROW + grown
  act(() => {
    useStore.setState({ chat: { [sessionId]: chat } })
    root.render(createElement(Probe, { key: sessionId, sessionId, chat, grown, hit }))
  })
}

const afterTheGrace = () => vi.spyOn(performance, 'now').mockReturnValue(performance.now() + INPUT_GRACE_MS)

let resized: (changed: { target: unknown }[]) => void
let watched: unknown[]
let heard: Map<string, (e: { buttons: number }) => void>

function pointer(type: string, buttons = 0) {
  act(() => heard.get(type)!({ buttons }))
}

function resizeTo(height: number) {
  scroller.clientHeight = height
  scroller.scrollTop += 0
  act(() => resized([{ target: scroller }]))
}

function wheelTo(top: number) {
  act(() => {
    if (top < scroller.scrollTop) view.leave()
    else view.noteScroll()
    scroller.scrollTop = top
    view.onScroll()
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  shown = null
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
    constructor(tell: typeof resized) {
      resized = tell
      watched = []
    }
    observe(on: unknown) {
      watched.push(on)
    }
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
  it('is at the bottom and shown as its rows are first painted', () => {
    show('s1', rows(1, 20))
    expect(painted).toEqual([{ top: scroller.bottom, settling: false }])
  })

  it('stays at the bottom while the rows measure taller than guessed', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    show('s1', chat, 700)
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('stays at the bottom when something other than a row appears in it, but not by a fold just closed', () => {
    show('s1', rows(1, 20))
    expect(watched).toContain(scroller.firstElementChild)
    const grows = () => {
      scroller.scrollHeight += 40
      act(() => resized([{ target: scroller.firstElementChild }]))
    }
    grows()
    expect(scroller.scrollTop).toBe(scroller.bottom)
    act(() => view.followOnceFolded())
    grows()
    expect(scroller.scrollTop).toBe(scroller.bottom - 40)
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
    act(() => view.leave())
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

  it('a hit still being loaded is given up once the person scrolls away', () => {
    show('s1', rows(50, 20))
    runFrames()
    act(() => useStore.setState({ searchTargets: { s1: { seq: 3, at: 1 } } }))
    show('s1', rows(50, 20), 0, { seq: 3, at: 1 })
    act(() => view.noteScroll())
    expect(useStore.getState().searchTargets['s1']).toBeDefined()
    act(() => view.leave())
    expect(useStore.getState().searchTargets['s1']).toBeUndefined()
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
      view.leave()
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
      view.leave()
      scroller.scrollTop = near
    })
    show('s1', rows(1, 20), 20)
    act(() => view.onScroll())
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(near)
  })

  it('lets go of a view moved up a pixel or two at a time with no input heard', () => {
    show('s1', rows(1, 20))
    runFrames()
    const top = scroller.scrollTop - 100
    while (scroller.scrollTop > top)
      act(() => {
        scroller.scrollTop -= 2
        view.onScroll()
      })
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(top)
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

describe('leaving the end, from the input on', () => {
  const atTheEnd = () => {
    show('s1', rows(1, 20))
    runFrames()
    act(() => view.leave())
    return scroller.scrollTop
  }
  const moveTo = (top: number) => act(() => {
    scroller.scrollTop = top
    view.onScroll()
  })

  it('a row that comes between the input and the first movement does not pull the view to the end, nor do the first pixels of it', () => {
    const top = atTheEnd()
    show('s1', rows(1, 21))
    resizeTo(390)
    expect(scroller.scrollTop).toBe(top)
    moveTo(top - 3)
    show('s1', rows(1, 22))
    moveTo(top - 40)
    show('s1', rows(1, 23))
    runFrames()
    expect(scroller.scrollTop).toBe(top - 40)
  })

  it('a new row that is measured lower than guessed is not the view coming back', () => {
    const top = atTheEnd()
    show('s1', rows(1, 20), 64)
    moveTo(top - 1)
    show('s1', rows(1, 20), 55)
    moveTo(top - 6)
    show('s1', rows(1, 21), 55)
    runFrames()
    expect(scroller.scrollTop).toBe(top - 6)
  })

  it.each([4, 8, 13].flatMap((cut) => ['before', 'after', 'never'].map((heard) => [cut, heard] as const)))(
    'a last row measured %i px lower while the view is 8 px up does not bring it back, its scroll event heard %s the render',
    (cut, heard) => {
      const top = atTheEnd()
      moveTo(top - 8)
      scroller.scrollHeight -= cut
      scroller.scrollTop += 0
      if (heard === 'before') act(() => view.onScroll())
      show('s1', rows(1, 20), -cut)
      if (heard === 'after') act(() => view.onScroll())
      moveTo(top - 20)
      moveTo(top - 40)
      show('s1', rows(1, 25), -cut)
      runFrames()
      expect(scroller.scrollTop).toBe(top - 40)
    },
  )

  it('steps of less than a pixel add up to leaving', () => {
    const top = atTheEnd()
    for (let up = 0.5; up <= 30; up += 0.5) {
      act(() => view.leave())
      moveTo(top - up)
    }
    afterTheGrace()
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(top - 30)
  })

  it('a wheel whose movement is there before the wheel is heard counts as movement', () => {
    show('s1', rows(1, 20))
    runFrames()
    const top = scroller.scrollTop - 240
    act(() => {
      scroller.scrollTop = top
      view.leave()
      view.onScroll()
    })
    afterTheGrace()
    show('s1', rows(1, 21))
    runFrames()
    expect(scroller.scrollTop).toBe(top)
  })

  it('a row followed just before the input is not followed once more on the frame after it', () => {
    show('s1', rows(1, 20))
    runFrames()
    show('s1', rows(1, 21))
    const top = scroller.scrollTop
    act(() => view.leave())
    moveTo(top - 7)
    runFrames()
    expect(scroller.scrollTop).toBe(top - 7)
  })

  it('an input that moved nothing ends by itself, and the next row is followed', () => {
    atTheEnd()
    act(() => view.endLanding())
    expect(useStore.getState().stickToBottom['s1']).not.toBe(false)
    afterTheGrace()
    show('s1', rows(1, 21))
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('a conversation shorter than its view has nothing above to leave for', () => {
    show('s1', rows(1, 2))
    runFrames()
    act(() => view.leave())
    show('s1', rows(1, 20))
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('is over once the view comes near the end again by itself, not by rows measured above it', () => {
    const top = atTheEnd()
    moveTo(top - 60)
    act(() => {
      scroller.scrollHeight += 20
      scroller.scrollTop += 20
      view.onScroll()
    })
    show('s1', rows(1, 20), 120)
    expect(scroller.scrollTop).toBe(top - 40)
    moveTo(scroller.bottom - 50)
    show('s1', rows(1, 25))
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
      view.noteScroll()
    })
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
    act(() => view.noteScroll())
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

  it('that opens another conversation as it ends leaves that one at its reading place', () => {
    useStore.setState({ stickToBottom: { s2: false }, scrollAnchor: {} })
    pressedAtTheEnd()
    show('s1', rows(1, 25))
    pointer('pointerup')
    show('s2', rows(101, 20))
    runFrames()
    expect(scroller.scrollTop).toBe(0)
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

  it('is held still also where the browser clamps the view to an end that came up', () => {
    pressedAtTheEnd()
    scroller.scrollHeight -= 40
    scroller.scrollTop += 0
    act(() => view.onScroll())
    show('s1', rows(1, 25))
    pointer('pointerup')
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('whose drag moved the view up a little is not pulled back either', () => {
    pressedAtTheEnd()
    const top = scroller.scrollTop - 50
    scroller.scrollTop = top
    act(() => view.onScroll())
    show('s1', rows(1, 21))
    pointer('pointerup')
    runFrames()
    expect(scroller.scrollTop).toBe(top)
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

  it('the store hears that a view is at the end again which rows shrinking under it brought there without moving it', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(scroller.bottom - 30)
    expect(useStore.getState().stickToBottom['s1']).toBe(false)
    show('s1', rows(1, 20), -30)
    expect(useStore.getState().stickToBottom['s1']).not.toBe(false)
  })

  it('the end is still followed when the box gets shorter just after a click or a wheel at the end', () => {
    show('s1', rows(1, 20))
    runFrames()
    resizeTo(400)
    act(() => view.noteScroll())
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

  it('a tool run opened and closed below a view that never moved follows again', () => {
    const chat = rows(1, 20)
    show('s1', chat)
    runFrames()
    act(() => view.letGo())
    show('s1', chat, 600)
    show('s1', chat)
    afterTheGrace()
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
    afterTheGrace()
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

  it('a row come back to and left again untouched is come back to once more', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(1234)
    for (const sessionId of ['s2', 's1', 's2', 's1']) {
      show(sessionId, sessionId === 's1' ? rows(1, 20) : rows(101, 20))
      runFrames()
    }
    expect(scroller.scrollTop).toBe(1234)
  })

  it('a row come back to that is at the end by now is followed from there', () => {
    show('s1', rows(1, 20))
    runFrames()
    wheelTo(1234)
    show('s2', rows(101, 20))
    runFrames()
    show('s1', rows(1, 17))
    runFrames()
    show('s1', rows(1, 25))
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('a conversation let go of at its end before it ever scrolled is opened at its end again', () => {
    show('s1', rows(1, 20))
    runFrames()
    act(() => view.letGo())
    show('s2', rows(101, 40))
    runFrames()
    show('s1', rows(1, 30))
    runFrames()
    expect(scroller.scrollTop).toBe(scroller.bottom)
  })

  it('a place a little above the end is come back to and kept as rows arrive', () => {
    show('s1', rows(1, 20))
    runFrames()
    const top = scroller.scrollTop - 50
    wheelTo(top)
    show('s2', rows(101, 20))
    runFrames()
    show('s1', rows(1, 20))
    runFrames()
    show('s1', rows(1, 25))
    runFrames()
    expect(scroller.scrollTop).toBe(top)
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
