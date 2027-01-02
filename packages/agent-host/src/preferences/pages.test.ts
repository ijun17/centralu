import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_PREFERENCES, type NormalizedEvent } from '@cc/protocol'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { PageFiles } from './pages.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'

const TEXT = '<style>session-name { font-size: 15px }</style>'

const { files: disk, paths } = realOs()
const at = paths.path

let root: string
let dir: string
let said: NormalizedEvent[]
let pages: PageFiles

const changes = () => said.filter((e) => e.type === 'pages_changed').length
const write = (name: string, text = TEXT) => disk.writeFileSync(at.join(dir, `${name}.html`), text)
const showing = (page: string | null) => ({ ...DEFAULT_UI_PREFERENCES, pages: page === null ? [] : [page] })

beforeEach(() => {
  root = tempRoot('cc-pages-')
  dir = at.join(root, 'pages')
  disk.mkdirSync(dir)
  said = []
  pages = new PageFiles(root, (e) => said.push(e), 50)
})

afterEach(async () => {
  pages.close()
  await removeTree(root)
})

describe('watching the folder', () => {
  it('watches only while a file of the person is shown', () => {
    const close = vi.fn()
    const watch = vi.spyOn(realOs().files, 'watch').mockReturnValue({ close, on: vi.fn() })
    try {
      write('Big names')
      pages.follow(showing(null))
      pages.follow({ ...showing(null), themeDark: 'hc-dark' })
      expect(watch).not.toHaveBeenCalled()
      pages.follow(showing('Big names'))
      expect(watch).toHaveBeenCalledOnce()
      pages.follow(showing(null))
      expect(close).toHaveBeenCalledOnce()
      expect(watch).toHaveBeenCalledOnce()
    } finally {
      watch.mockRestore()
    }
  })

  it('takes a report that names no file for a change (#3292)', async () => {
    const watch = vi.spyOn(realOs().files, 'watch').mockReturnValue({ close: () => {}, on: vi.fn() })
    try {
      write('Big names')
      pages.follow(showing('Big names'))
      watch.mock.calls[0]![2]('rename', null)
      await eventually(() => changes() === 1)
    } finally {
      watch.mockRestore()
    }
  })

  it('goes on when the folder is taken away and made again, and for a file that comes later', async () => {
    disk.rmSync(dir, { recursive: true })
    pages.follow(showing('Big names'))
    for (const _ of [1, 2]) {
      write('Big names')
      await eventually(() => changes() > 0, 10_000)
      disk.rmSync(dir, { recursive: true })
      await eventually(() => disk.existsSync(dir), 10_000)
      said.length = 0
    }
  }, 30_000 * SLOW)

  it('announces a save of the page that is on, once per burst of writes', async () => {
    write('Big names')
    pages.follow(showing('Big names'))
    const quiet = async () => {
      for (let seen = -1; seen !== changes(); ) {
        seen = changes()
        await new Promise((r) => setTimeout(r, 300))
      }
    }
    const until = Date.now() + 10_000 * SLOW
    while (changes() === 0) {
      if (Date.now() > until) throw new Error('the watcher never reported a write')
      write('Big names')
      await eventually(() => changes() > 0, 500).catch(() => {})
    }
    await quiet()
    const before = changes()
    for (const size of [14, 15, 16]) write('Big names', `<style>session-name { font-size: ${size}px }</style>`)
    await eventually(() => changes() > before, 10_000)
    await quiet()
    expect(changes()).toBe(before + 1)
  }, 30_000 * SLOW)
})

describe('what lies in the folder', () => {
  it('is listed by file name with its text, and a name this OS or the setting could not hold is not', async () => {
    write('Big names')
    write('evening', '<title>Evening</title>')
    write('.hidden')
    write('x'.repeat(81))
    disk.writeFileSync(at.join(dir, 'notes.txt'), 'no page')
    expect(await pages.list()).toEqual({
      folder: dir,
      files: [
        { name: 'Big names', path: at.join(dir, 'Big names.html'), text: TEXT },
        { name: 'evening', path: at.join(dir, 'evening.html'), text: '<title>Evening</title>' },
      ],
    })
  })

  it('is empty when there is no folder, and a file that is too large is listed without its text', async () => {
    write('Huge', 'x'.repeat(256 * 1024 + 1))
    expect((await pages.list()).files).toMatchObject([{ name: 'Huge', text: '' }])
    disk.rmSync(dir, { recursive: true })
    expect((await pages.list()).files).toEqual([])
  })

  it('moves a removed file to a place of its own each time, and never one outside the folder', async () => {
    write('a')
    const first = await pages.remove('a')
    write('a')
    expect(await pages.remove('a')).not.toBe(first)
    expect(disk.readdirSync(at.join(dir, '.removed'))).toHaveLength(2)
    expect(await pages.remove('a')).toBeNull()
    await expect(pages.remove('../a')).rejects.toThrow(/Not a name/)
  })
})

describe('the question to the window', () => {
  it('is answered by the first window, and by nobody after the limit', async () => {
    const asked = pages.ask('Big names')
    const question = said.find((e) => e.type === 'page_question')
    if (question?.type !== 'page_question') throw new Error('nothing was asked')
    expect(question.name).toBe('Big names')
    pages.answer(question.requestId, ['Line 1: x'])
    pages.answer(question.requestId, [])
    expect(await asked).toEqual(['Line 1: x'])
    expect(await pages.ask('Big names')).toBeNull()
  })
})
