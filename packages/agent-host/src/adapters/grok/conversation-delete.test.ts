import { describe, expect, it } from 'vitest'
import { deleteGrokConversation } from './conversation-delete.js'
import { GrokAdapter } from './index.js'

const ID = '01a25b49-26c7-7731-a235-dcbfa20ceab8'

// What `grok sessions delete` wrote on stdout, exiting 0 each time, measured on 1.0.106 under a temporary home
describe("Grok Build's conversation delete", () => {
  it('asks its CLI for the session by id and is done when it says so', async () => {
    const asked: (readonly string[])[] = []
    await deleteGrokConversation(ID, async (args) => {
      asked.push(args)
      return { stdout: `Deleted session ${ID}\n` }
    })
    expect(asked).toEqual([['sessions', 'delete', '--', ID]])
  })

  it('takes a session already gone as deleted', async () => {
    await expect(deleteGrokConversation(ID, async () => ({ stdout: `Session '${ID}' not found.\n` }))).resolves.toBeUndefined()
  })

  it.each([
    ['no answer', ''],
    ['another answer', 'warning: the session store is busy\n'],
    ["another 'not found'", 'Error: config file not found\n'],
    ["a 'not found' under a warning", `warning: leader socket not found\nSession '${ID}' not found.\n`],
    ["another session's answer", "Session '01a25bab-d096-7531-8a7e-0132bc4eaaa6' not found.\n"],
    ['a deleted session of another id', 'Deleted session 01a25bab-d096-7531-8a7e-0132bc4eaaa6\n'],
  ])('throws on %s, so nothing says the file went', async (_case, stdout) => {
    await expect(deleteGrokConversation(ID, async () => ({ stdout }))).rejects.toThrow(`Grok Build did not delete the conversation ${ID}`)
  })

  it('throws a failed run as it came', async () => {
    const error = new Error('Grok Build could not be started (ENOENT)')
    await expect(deleteGrokConversation(ID, () => Promise.reject(error))).rejects.toBe(error)
  })

  it('is what the adapter offers the archive, so its sessions offer the file to be deleted', () => {
    expect(typeof new GrokAdapter().deleteExternalConversation).toBe('function')
  })
})
