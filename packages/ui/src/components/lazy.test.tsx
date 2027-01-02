import { Component, createElement, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { standInPage } from '../app/stand-in-page.test-helpers.js'
import { lazyComponent } from './lazy.jsx'

afterEach(() => vi.unstubAllGlobals())

function draw(node: ReactNode): void {
  const page = standInPage()
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('document', page)
  createRoot(page.createElement('div')).render(node)
}

it('a part drawn for the first time has run its effects before anything else can happen', async () => {
  const order: string[] = []
  const Part = () => {
    useLayoutEffect(() => queueMicrotask(() => order.push('the next moment')), [])
    useEffect(() => void order.push('effects'), [])
    return null
  }
  const Lazy = lazyComponent(async () => Part)
  draw(createElement(Lazy))
  await vi.waitFor(() => expect(order).toHaveLength(2))
  expect(order).toEqual(['effects', 'the next moment'])
})

it('a part that could not be loaded throws where it is drawn', async () => {
  const caught: unknown[] = []
  class Catch extends Component<{ children: ReactNode }, { failed: boolean }> {
    override state = { failed: false }
    static getDerivedStateFromError = () => ({ failed: true })
    override componentDidCatch = (error: unknown) => void caught.push(error)
    override render = () => (this.state.failed ? null : this.props.children)
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const gone = new Error('the file is gone')
  const Lazy = lazyComponent(async () => Promise.reject(gone))
  draw(createElement(Catch, null, createElement(Lazy)))
  await vi.waitFor(() => expect(caught).toEqual([gone]))
})
