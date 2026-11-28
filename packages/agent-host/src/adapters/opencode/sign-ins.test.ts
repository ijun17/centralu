import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { failureOf } from '../token-limits/failure.test-helpers.js'
import { readOpenCodeSignIns } from './sign-ins.js'

const { files, paths } = realOs()
const readText = (path: string) => files.promises.readFile(path, 'utf8')

/** Made-up entries in the shape opencode 1.19.4 writes them; never a real sign-in */
const OPENAI = { type: 'oauth', refresh: 'ref-secret', access: 'acc-openai', expires: 1_790_000_000_000, accountId: 'acct-1' }
const COPILOT = { type: 'oauth', refresh: 'gho_same', access: 'gho_same', expires: 0 }

describe("reading OpenCode's sign-ins file (#2462)", () => {
  let dir: string
  let file: string
  const write = (value: unknown) => files.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  beforeEach(() => {
    dir = tempRoot('opencode-sign-ins-')
    file = paths.path.join(dir, 'auth.json')
  })
  afterEach(() => removeTree(dir))

  it('reads the ChatGPT and Copilot entries, only the fields it needs, never the refresh token', async () => {
    write({ openai: OPENAI, 'github-copilot': COPILOT })
    const read = await readOpenCodeSignIns(file, readText)
    expect(read).toEqual({ openai: { access: 'acc-openai', expires: 1_790_000_000_000, accountId: 'acct-1' }, githubCopilot: { access: 'gho_same', expires: 0 } })
    expect(JSON.stringify(read)).not.toContain('ref-secret')
  })

  it('keeps no token of a GitHub Enterprise Copilot sign-in, which is for its own server; an empty URL is not one', async () => {
    write({ 'github-copilot': { ...COPILOT, access: 'ghe-secret', enterpriseUrl: 'https://github.example.com' } })
    const read = await readOpenCodeSignIns(file, readText)
    expect(read).toEqual({ githubCopilot: { enterprise: true } })
    expect(JSON.stringify(read)).not.toContain('secret')
    write({ 'github-copilot': { ...COPILOT, enterpriseUrl: '' } })
    expect(await readOpenCodeSignIns(file, readText)).toEqual({ githubCopilot: { access: 'gho_same', expires: 0 } })
  })

  it('reads a ChatGPT entry without an account id', async () => {
    const { accountId: _, ...noAccount } = OPENAI
    write({ openai: noAccount })
    expect(await readOpenCodeSignIns(file, readText)).toEqual({ openai: { access: 'acc-openai', expires: 1_790_000_000_000 } })
  })

  it('has no sign-in when the file is missing, or holds only entries whose limits are not read', async () => {
    expect(await readOpenCodeSignIns(file, readText)).toEqual({})
    expect(await readOpenCodeSignIns(paths.path.join(file, 'below-a-file'), readText)).toEqual({})
    write({ openai: { type: 'api', key: 'sk-secret' }, anthropic: { type: 'oauth', refresh: 'r', access: 'a', expires: 1 }, opencode: { type: 'api', key: 'k' } })
    expect(await readOpenCodeSignIns(file, readText)).toEqual({})
  })

  it('checks each entry alone: one of another shape leaves the other', async () => {
    write({ openai: { ...OPENAI, access: '' }, 'github-copilot': COPILOT })
    expect(await readOpenCodeSignIns(file, readText)).toEqual({ githubCopilot: { access: 'gho_same', expires: 0 } })
    write({ openai: OPENAI, 'github-copilot': { ...COPILOT, type: 'wellknown' } })
    expect(Object.keys(await readOpenCodeSignIns(file, readText))).toEqual(['openai'])
    write({ openai: { ...OPENAI, expires: 'soon' }, 'github-copilot': 'gho_text' })
    expect(await readOpenCodeSignIns(file, readText)).toEqual({})
  })

  it('says the sign-ins could not be read when the file is not JSON, not an object, or cannot be opened, never quoting it', async () => {
    write('{"openai":{"access":"acc-secret"')
    const notJson = await failureOf(readOpenCodeSignIns(file, readText))
    expect(notJson).toMatchObject({ kind: 'no-token', detail: 'auth file is not JSON' })
    write(['acc-secret'])
    expect(await failureOf(readOpenCodeSignIns(file, readText))).toMatchObject({ kind: 'no-token', detail: 'auth file is not an object' })
    const denied = await failureOf(readOpenCodeSignIns(file, async () => Promise.reject(Object.assign(new Error(`EACCES: ${file}`), { code: 'EACCES' }))))
    expect(denied).toMatchObject({ kind: 'no-token', detail: 'auth file EACCES' })
    const odd = await failureOf(readOpenCodeSignIns(file, async () => Promise.reject(new Error('acc-secret'))))
    expect(odd.detail).toBe('auth file unreadable')
    expect(`${notJson.detail} ${denied.detail} ${odd.detail}`).not.toContain('secret')
  })
})
