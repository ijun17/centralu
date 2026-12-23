import { describe, expect, it } from 'vitest'
import { awayNote } from './deleteNote.js'

describe('the Delete project dialog’s sentence for a project on a machine that is not connected (#2330)', () => {
  it('names the machine, says the project only leaves the list now, and that the rest happens there once it is connected again', () => {
    expect(awayNote('Laptop')).toBe('Not connected to Laptop, so the project only leaves the list now. The rest happens on Laptop when it is connected again.')
  })
})
