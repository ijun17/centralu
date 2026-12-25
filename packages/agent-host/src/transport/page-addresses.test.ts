import { describe, expect, it } from 'vitest'
import { PageAddresses } from './page-addresses.js'

const keyOf = (url: string) => new URL(url).pathname.split('/')[1]!

describe('page addresses', () => {
  it('gives every page an address of its own, and keeps the last ones given or asked for again', () => {
    const pages = new PageAddresses<string>(2)
    const [a, b] = [pages.give(4100, 'a'), pages.give(4100, 'b')]
    expect(a).toMatch(/^http:\/\/127\.0\.0\.1:4100\/[\w-]{43}\/$/)
    expect(pages.again((page) => page === 'a')).toBe(a)
    expect(pages.again((page) => page === 'c')).toBeUndefined()
    const c = pages.give(4100, 'c')
    expect([a, b, c].map((url) => pages.at(keyOf(url)))).toEqual([{ page: 'a', url: a }, undefined, { page: 'c', url: c }])
  })

  it('forgets the pages that are gone, so they take no place from the others', () => {
    const pages = new PageAddresses<string>(2)
    const a = pages.give(4100, 'a')
    for (const page of ['b', 'c', 'd']) {
      const url = pages.give(4100, page)
      pages.forget((each) => each === page)
      expect(pages.at(keyOf(url))).toBeUndefined()
    }
    expect(pages.at(keyOf(a))).toEqual({ page: 'a', url: a })
  })
})
