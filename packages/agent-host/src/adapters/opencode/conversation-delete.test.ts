import { describe, expect, it } from 'vitest'
import { deleteOpenCodeConversation } from './conversation-delete.js'
import { OpenCodeAdapter } from './index.js'

const ID = 'ses_da4b70112ffeBHbka5Judi8MU3'
// What `opencode session delete` wrote, measured on 1.19.4 under a temporary home (its colours included)
const failed = (code: number, stderr: string) => Object.assign(new Error(`opencode exited ${code}`), { stdout: '', stderr, code })

describe("OpenCode's conversation delete", () => {
  it('asks its CLI for the session by id, its plugins kept out, and is done when it says it deleted that session', async () => {
    const asked: (readonly string[])[] = []
    await deleteOpenCodeConversation(ID, async (args) => {
      asked.push(args)
      return { stdout: '', stderr: `\u001b[92m\u001b[1mSession ${ID} deleted\u001b[0m\n` }
    })
    expect(asked).toEqual([['session', 'delete', '--pure', ID]])
  })

  it('takes a session already gone as deleted', async () => {
    await expect(deleteOpenCodeConversation(ID, () => Promise.reject(failed(1, `\u001b[91m\u001b[1mError: \u001b[0mSession not found: ${ID}\n`)))).resolves.toBeUndefined()
  })

  it.each([
    ['another failure of the CLI', failed(1, 'Error: database is locked\n')],
    ['a CLI that could not start', Object.assign(new Error('OpenCode could not be started (ENOENT)'), { code: 'ENOENT' })],
    ['a timeout', Object.assign(failed(1, ''), { code: null, ended: 'timeout' })],
  ])('throws %s, so nothing says the file went', async (_case, error) => {
    await expect(deleteOpenCodeConversation(ID, () => Promise.reject(error))).rejects.toBe(error)
  })

  // An id OpenCode could read as an option (`--help`, `-v`) or as nothing exits 0 having deleted nothing (measured on
  // 1.19.4), and its CLI refuses `--`: such an id is refused before anything runs
  it.each(['--help', '-v', '', ' ', 'ses_da4b70112ffeBHbka5Judi8MU3 --help', 'ses_da4b\n70112ffe'])('refuses the id %j without running its CLI', async (id) => {
    const asked: (readonly string[])[] = []
    await expect(
      deleteOpenCodeConversation(id, async (args) => {
        asked.push(args)
        return { stdout: '', stderr: '' }
      }),
    ).rejects.toThrow('as an option, so nothing was deleted')
    expect(asked).toEqual([])
  })

  // Any other id is OpenCode's to judge, so an id of a shape a newer OpenCode makes still reaches it
  it.each(['ses_da4b70112ffeBHbka5Judi8MU3', 'ses_01JABCDEFGHJKMNPQRSTVWXYZ', 'msg_da4b70112ffeBHbka5Judi8MU3'])('runs its CLI for the id %j', async (id) => {
    const asked: (readonly string[])[] = []
    await deleteOpenCodeConversation(id, async (args) => {
      asked.push(args)
      return { stdout: '', stderr: `Session ${id} deleted\n` }
    })
    expect(asked).toEqual([['session', 'delete', '--pure', id]])
  })

  // Exit 0 is not enough: a bare `help` exits 0 with its usage on stdout (measured on 1.19.4)
  it.each([
    ['its usage', 'opencode session delete <sessionID>\n\ndelete a session\n', ''],
    ['nothing', '', ''],
    ['another session deleted', '', '\u001b[92m\u001b[1mSession ses_da4b738fcffet6n91s6Ax3VCor deleted\u001b[0m\n'],
  ])('throws an exit 0 with %s, so nothing says the file went', async (_case, stdout, stderr) => {
    await expect(deleteOpenCodeConversation(ID, async () => ({ stdout, stderr }))).rejects.toThrow(`OpenCode did not say it deleted the conversation ${ID}`)
  })

  it("throws a 'not found' of another session's id", async () => {
    const error = failed(1, 'Error: Session not found: ses_da4b738fcffet6n91s6Ax3VCor\n')
    await expect(deleteOpenCodeConversation(ID, () => Promise.reject(error))).rejects.toBe(error)
  })

  it('is what the adapter offers the archive, so its sessions offer the file to be deleted', () => {
    expect(typeof new OpenCodeAdapter().deleteExternalConversation).toBe('function')
  })
})
