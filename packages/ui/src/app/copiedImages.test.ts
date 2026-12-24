import { afterEach, expect, it, vi } from 'vitest'
import { inlineSelectedImages } from './copiedImages.js'

afterEach(() => void vi.unstubAllGlobals())

it('an image that cannot be encoded does not keep the bytes of the others out of a copy', () => {
  const images = ['blob:broken', 'blob:whole'].map((src) => ({ src, naturalWidth: 1, naturalHeight: 1 }))
  const toDataURL = vi.fn(() => 'data:image/png;base64,AAAA').mockImplementationOnce(() => {
    throw new Error('cannot be encoded')
  })
  vi.stubGlobal('document', {
    images,
    getSelection: () => ({ isCollapsed: false, containsNode: () => true }),
    createElement: () => ({ getContext: () => null, toDataURL }),
  })
  inlineSelectedImages()
  expect(images.map((i) => i.src)).toEqual(['blob:broken', 'data:image/png;base64,AAAA'])
})
