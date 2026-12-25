import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Virtualizer } from '@tanstack/react-virtual'
import { useStore, type ChatItem } from '../../../store/store.js'
import { useMissingRows } from './useMissingRows.js'

const ROW = 100
const VIEW = 500
const LOADED = 50
const OLDER = 34
const { loadOlder } = useStore.getState()

const loaded: ChatItem[] = Array.from({ length: LOADED }, (_, i) => ({ kind: 'assistant', seq: OLDER + i + 1, text: '' }))
const withOlder: ChatItem[] = [...Array.from({ length: OLDER }, (_, i): ChatItem => ({ kind: 'assistant', seq: i + 1, text: '' })), ...loaded]

const scroller = { scrollTop: 0, scrollHeight: 0, clientHeight: VIEW, getBoundingClientRect: () => ({ top: 0 }) }
let root: Root
let view: ReturnType<typeof useMissingRows>

function Probe({ chat, grown }: { chat: ChatItem[]; grown: number }) {
  const measurementsCache = chat.map((_, i) => ({ index: i, start: i * ROW + (i > 0 ? grown : 0), end: (i + 1) * ROW + grown }))
  view = useMissingRows({
    sessionId: 's1',
    scrollRef: useRef(scroller as unknown as HTMLDivElement),
    chat,
    virtualizer: { measurementsCache } as unknown as Virtualizer<HTMLDivElement, Element>,
    stickToBottom: useRef(false),
    stillLanding: useRef(false),
    knownTop: useRef(0),
  })
  view.listRef.current = { getBoundingClientRect: () => ({ top: -scroller.scrollTop }) } as unknown as HTMLDivElement
  return null
}

function show(chat: ChatItem[], grown = 0) {
  scroller.scrollHeight = chat.length * ROW + grown
  scroller.scrollTop = Math.min(scroller.scrollTop, scroller.scrollHeight - VIEW)
  act(() => root.render(createElement(Probe, { chat, grown })))
}

function loadFrom(top: number) {
  scroller.scrollTop = top
  show(loaded)
  void view.load(false)
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  const doc = { addEventListener() {}, removeEventListener() {}, defaultView: { document: { activeElement: null }, HTMLIFrameElement: class {} } }
  root = createRoot({
    nodeType: 1, tagName: 'DIV', nodeName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc,
    addEventListener() {}, removeEventListener() {}, textContent: '',
  } as unknown as Element)
  useStore.setState({ history: {}, loadOlder: () => new Promise<void>(() => {}) })
})

afterEach(() => {
  act(() => root.unmount())
  useStore.setState({ loadOlder })
  vi.unstubAllGlobals()
})

describe('keeping what is read in place as older rows come in', () => {
  it('a view moved far up stays there as rows measure taller, its scroll event coming after them', () => {
    loadFrom(0)
    show(withOlder)
    expect(scroller.scrollTop).toBe(OLDER * ROW)
    scroller.scrollTop = 0
    show(withOlder, 74)
    expect(scroller.scrollTop).toBe(0)
  })

  it('a short scroll up, its event still to come, is kept as the page comes in', () => {
    loadFrom(100)
    scroller.scrollTop = 70
    show(withOlder)
    expect(scroller.scrollTop).toBe(OLDER * ROW + 70)
  })

  it('a view the browser itself kept in place is not moved again', () => {
    loadFrom(100)
    scroller.scrollTop = OLDER * ROW + 100
    show(withOlder)
    expect(scroller.scrollTop).toBe(OLDER * ROW + 100)
    show(withOlder, 74)
    expect(scroller.scrollTop).toBe(OLDER * ROW + 174)
  })

  it('a scroll whose event came is not counted a second time', () => {
    loadFrom(100)
    show(withOlder)
    scroller.scrollTop -= 50
    view.onScroll()
    show(withOlder, 74)
    expect(scroller.scrollTop).toBe(OLDER * ROW + 124)
  })

  it('a view the browser lowered because the list got shorter is not taken for a scroll up', () => {
    loadFrom(4480)
    show(loaded, -60)
    expect(scroller.scrollTop).toBe(4420)
  })

  it('a view moved far up while the page still loads keeps its new place as the page comes in', () => {
    loadFrom(3000)
    useStore.setState({ history: { s1: { oldestSeq: OLDER + 1, more: true, loading: true } } })
    scroller.scrollTop = 100
    show(loaded)
    show(withOlder)
    expect(scroller.scrollTop).toBe(OLDER * ROW + 100)
  })
})
