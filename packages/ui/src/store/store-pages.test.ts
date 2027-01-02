import { describe, expect, it, vi } from 'vitest'
import type { PageFolder } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'

vi.mock('../page/unused.js', () => ({ unused: (text: string) => [`read ${text}`] }))

const folder = (text: string): PageFolder => ({ folder: '/pages', files: [{ name: 'a', path: '/pages/a.html', text }] })

describe('the pages in the window', () => {
  it('an answer that comes late never takes the place of a newer one', async () => {
    const platform = new MockPlatform()
    useStore.setState({ platform })
    let late: (read: PageFolder) => void = () => {}
    vi.spyOn(platform.pages, 'list').mockReturnValueOnce(new Promise((answer) => (late = answer))).mockResolvedValueOnce(folder('new'))
    const first = useStore.getState().refreshPages()
    await useStore.getState().refreshPages()
    late(folder('old'))
    await first
    expect(useStore.getState().pages.map((p) => p.text)).toEqual(['new'])
  })

  it('a question of the host is answered from the file as it lies there', async () => {
    const platform = new MockPlatform()
    useStore.setState({ platform, pages: [] })
    vi.spyOn(platform.pages, 'list').mockResolvedValue(folder('now'))
    const answer = vi.spyOn(platform.pages, 'answer')
    useStore.getState().dispatchEvent({ type: 'page_question', requestId: 'q', name: 'a' })
    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith({ requestId: 'q', says: ['read now'] }))
  })
})
