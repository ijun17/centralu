import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handoffNoteBytes, handoffNoteDir, handoffNotePath, sweepHandoffNotes, writeHandoffNote, writeHandoffNoteSync } from './handoff-note-files.js'
import { noteSeat } from '../session-facts.js'
import { itSymlink, linkDir } from '../../link.test-helpers.js'

/**
 * Where a handoff note lives (#142) — under the data folder at
 * `handoff/<project id>/<session id>.md`. Both ids become a path segment, so anything that is not
 * exactly one segment is denied a spot.
 */
let data: string
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'cc-handoff-notes-'))
  vi.stubEnv('CC_DATA_DIR', data)
})
afterEach(() => {
  rmSync(data, { recursive: true, force: true })
})

describe('where a note lives (#142)', () => {
  it('under the data folder, one folder per project, one file per session', async () => {
    const path = await writeHandoffNote('p1', 's1', 'note')
    expect(path).toBe(join(data, 'handoff', 'p1', 's1.md'))
    expect(handoffNotePath('p1', 's1')).toBe(path)
    expect(readFileSync(path, 'utf8')).toBe('note')
  })

  // #2783: the Assistant has no project; its notes have a folder of their own, which the sweep walks too
  it("the Assistant's in a folder of its own, which only the Assistant gets and the sweep keeps clean", async () => {
    const seat = noteSeat(null, true)!
    expect(noteSeat('p1', true)).toBe('p1')
    expect(noteSeat(null, false)).toBeNull()
    const path = await writeHandoffNote(seat, 's1', 'note')
    expect(path).toBe(join(data, 'handoff', 'assistant', 's1.md'))
    await writeHandoffNote(seat, 'gone', 'orphaned')
    await sweepHandoffNotes((id) => id === 's1')
    expect(readdirSync(handoffNoteDir(seat))).toEqual(['s1.md'])
    await sweepHandoffNotes(() => false, seat)
    expect(readdirSync(handoffNoteDir(seat))).toEqual([])
  })

  it('an id that is a path is denied a spot — neither the project id nor the session id', () => {
    expect(() => handoffNoteDir('../../Documents')).toThrow(/Not a project id/)
    expect(() => handoffNotePath('p1', '../../../.ssh/authorized_keys')).toThrow(/Not a session id/)
    expect(() => handoffNotePath('..', 's1')).toThrow(/Not a project id/)
  })

  itSymlink('cleanup never follows a link — whether it sits at the folder\'s spot or the file\'s', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cc-handoff-outside-'))
    try {
      writeFileSync(join(outside, 'NOTES.md'), 'outside text')
      await writeHandoffNote('p1', 'gone', 'orphaned text')
      // Someone placed a link inside the data folder — one at the project folder's spot, one at the note's spot
      mkdirSync(join(data, 'handoff'), { recursive: true })
      linkDir(outside, join(data, 'handoff', 'p2'))
      symlinkSync(join(outside, 'NOTES.md'), join(data, 'handoff', 'p1', 'link.md'))

      await sweepHandoffNotes(() => false)
      expect(existsSync(join(data, 'handoff', 'p1', 'gone.md'))).toBe(false) // the orphan was removed
      expect(readdirSync(outside)).toEqual(['NOTES.md']) // what is past the link is untouched
      expect(readFileSync(join(outside, 'NOTES.md'), 'utf8')).toBe('outside text')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('a note written over a link (#850)', () => {
  /*
   * The note's spot is cleared with the data folder's removal (recursive, so Node honours its Windows retries). A link
   * sitting there must go as itself: what it points at is not the host's to delete.
   */
  it.skipIf(process.platform === 'win32')('removes a link to a folder at the note spot, never the folder it points at', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cc-handoff-outside-'))
    try {
      writeFileSync(join(outside, 'keep.txt'), 'keep')
      mkdirSync(handoffNoteDir('p1'), { recursive: true })
      linkDir(outside, handoffNotePath('p1', 's1'))
      await writeHandoffNote('p1', 's1', 'async')
      expect(readFileSync(handoffNotePath('p1', 's1'), 'utf8')).toBe('async')
      rmSync(handoffNotePath('p1', 's1'))
      linkDir(outside, handoffNotePath('p1', 's1'))
      writeHandoffNoteSync('p1', 's1', 'sync')
      expect(readFileSync(handoffNotePath('p1', 's1'), 'utf8')).toBe('sync')
      expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('what a note takes, as the session archive adds it up (#204, #850 item 19)', () => {
  it('counts the note: none is nothing', async () => {
    expect(await handoffNoteBytes('p1', 's1')).toBe(0)
    mkdirSync(handoffNoteDir('p1'), { recursive: true })
    writeFileSync(handoffNotePath('p1', 's1'), 'hand over')
    expect(await handoffNoteBytes('p1', 's1')).toBe(9)
  })

  // Windows needs a privilege to create a symbolic link; the rule is the same there
  it.skipIf(process.platform === 'win32')('counts a link at the note spot for nothing, never what it points at', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cc-handoff-outside-'))
    try {
      writeFileSync(join(outside, 'big.bin'), Buffer.alloc(10_000))
      mkdirSync(handoffNoteDir('p1'), { recursive: true })
      symlinkSync(join(outside, 'big.bin'), handoffNotePath('p1', 's1'))
      expect(await handoffNoteBytes('p1', 's1')).toBe(0)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})
