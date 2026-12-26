import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { refuseIfGone } from './conversation-delete.js'
import { claudeKey } from './folder-records.js'
import { __setSessionApiForTest, deleteClaudeSession } from './history.js'
import { ClaudeAdapter } from './index.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const { files, paths } = realOs()
const { join } = paths.path
const { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } = files

const refusal = (code: string) => Object.assign(new Error(`${code}: refused`), { code })

describe("Claude Code's conversation delete, by the installed SDK", () => {
  let config = ''
  let folder = ''
  let id = ''

  beforeEach(() => {
    config = tempRoot('cc-claude-delete-')
    folder = join(config, 'work')
    mkdirSync(folder)
    id = randomUUID()
    vi.stubEnv('CLAUDE_CONFIG_DIR', config)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    __setSessionApiForTest(undefined)
    await removeTree(config)
  })

  function conversation(ranIn = folder, whose = id, parts = { transcript: true }) {
    const at = join(config, 'projects', claudeKey(ranIn))
    const [transcript, subagents] = [join(at, `${whose}.jsonl`), join(at, whose)]
    mkdirSync(join(subagents, 'subagents'), { recursive: true })
    writeFileSync(join(subagents, 'subagents', 'agent-1.jsonl'), '{}\n')
    if (parts.transcript) writeFileSync(transcript, `${JSON.stringify({ type: 'user', sessionId: whose, cwd: ranIn, uuid: randomUUID(), message: { role: 'user', content: 'hi' } })}\n`)
    return () => [transcript, subagents].filter((p) => existsSync(p))
  }

  it('takes the conversation and its subagents, and no other one', async () => {
    const left = conversation()
    const other = conversation(folder, randomUUID())
    await deleteClaudeSession(id, folder)
    expect([left(), other().length]).toEqual([[], 2])
  })

  it('is done when the conversation is gone already', async () => {
    const other = conversation(folder, randomUUID())
    await expect(deleteClaudeSession(id, folder)).resolves.toBeUndefined()
    expect(other()).toHaveLength(2)
  })

  it('is done when Claude Code keeps no conversations at all', async () => {
    await expect(deleteClaudeSession(id, folder)).resolves.toBeUndefined()
  })

  it('takes a conversation kept under another folder than the one given, as when a link to it is gone', async () => {
    const left = conversation()
    await deleteClaudeSession(id, join(config, 'link-that-is-gone'))
    expect(left()).toEqual([])
  })

  it('passes over a plain file among the folders, such as the .DS_Store of macOS', async () => {
    const file = join(config, 'projects', '.DS_Store')
    const left = conversation()
    writeFileSync(file, 'kept')
    const rm = files.promises.rm.bind(files.promises)
    vi.spyOn(files.promises, 'rm').mockImplementation((path, options) => (String(path).startsWith(file) ? Promise.reject(refusal('ENOTDIR')) : rm(path, options)))
    await deleteClaudeSession(id, join(config, 'link-that-is-gone'))
    expect([left(), readFileSync(file, 'utf8')]).toEqual([[], 'kept'])
  })

  it('takes the subagents that a delete cut short left behind', async () => {
    const left = conversation(folder, id, { transcript: false })
    await deleteClaudeSession(id, folder)
    expect(left()).toEqual([])
  })

  it('removes a link by its name and leaves what is behind it', async () => {
    const behind = join(config, 'behind')
    mkdirSync(behind)
    writeFileSync(join(behind, 'kept.txt'), 'kept')
    const at = join(config, 'projects', claudeKey(folder))
    mkdirSync(at, { recursive: true })
    symlinkSync(behind, join(at, id), 'junction')
    await deleteClaudeSession(id, folder)
    expect([existsSync(join(at, id)), readFileSync(join(behind, 'kept.txt'), 'utf8')]).toEqual([false, 'kept'])
  })

  it('looks where the SDK looks when the config folder is written in another Unicode form', async () => {
    const written = join(config, 'cafe\u0301')
    vi.stubEnv('CLAUDE_CONFIG_DIR', written)
    const at = join(written.normalize('NFC'), 'projects', 'elsewhere')
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, `${id}.jsonl`), '{}\n')
    await deleteClaudeSession(id, folder)
    expect(existsSync(join(at, `${id}.jsonl`))).toBe(false)
  })

  it.each(['', '\uFEFF'])("also looks where the person's settings send Claude Code, in either Unicode form (a file that begins with %j)", async (mark) => {
    const other = join(config, 'cafe\u0301')
    const at = join(other.normalize('NFC'), 'projects', claudeKey(folder))
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, `${id}.jsonl`), '{}\n')
    writeFileSync(join(config, 'settings.json'), mark + JSON.stringify({ env: { CLAUDE_CONFIG_DIR: other } }))
    await deleteClaudeSession(id, folder)
    expect(existsSync(join(at, `${id}.jsonl`))).toBe(false)
  })

  it.each([
    ['empty', () => vi.stubEnv('CLAUDE_CONFIG_DIR', '')],
    ['relative', () => vi.stubEnv('CLAUDE_CONFIG_DIR', 'no-such-config')],
    ['relative in the settings', () => writeFileSync(join(config, 'settings.json'), JSON.stringify({ env: { CLAUDE_CONFIG_DIR: '~/claude' } }))],
  ])('does not say the conversation went when the config folder is %s: Claude Code reads that from the folder of the session', async (_how, set) => {
    set()
    await expect(deleteClaudeSession(id, folder)).rejects.toThrow(`Session ${id} not found`)
  })

  it('fails when it cannot read where the settings send Claude Code', async () => {
    writeFileSync(join(config, 'settings.json'), '{ not json')
    await expect(deleteClaudeSession(id, folder)).rejects.toThrow(`Claude Code's settings in ${config} could not be read`)
  })

  it('takes only an id for a name', async () => {
    mkdirSync(join(config, 'projects', 'any'), { recursive: true })
    writeFileSync(join(config, 'other'), 'kept')
    __setSessionApiForTest({ deleteSession: () => Promise.reject(new Error('Session ../../other not found in project directory')) })
    await expect(deleteClaudeSession('../../other', folder)).rejects.toThrow('not found')
    expect(existsSync(join(config, 'other'))).toBe(true)
  })

  it('fails when it cannot look, so nothing says the conversation went', async () => {
    vi.spyOn(files.promises, 'readdir').mockRejectedValue(refusal('EACCES'))
    await expect(deleteClaudeSession(id, folder)).rejects.toThrow('EACCES: refused')
  })

  it('fails when what it finds cannot be removed', async () => {
    conversation(folder, id, { transcript: false })
    vi.spyOn(files.promises, 'rm').mockRejectedValue(refusal('EBUSY'))
    await expect(deleteClaudeSession(id, folder)).rejects.toThrow('EBUSY: refused')
  })

  it.each(['EPERM: operation not permitted, unlink', 'Invalid sessionId: ../other', 'Session store not found'])('passes on any other failure and touches nothing: %s', async (message) => {
    const left = conversation()
    __setSessionApiForTest({ deleteSession: () => Promise.reject(new Error(message)) })
    await expect(deleteClaudeSession(id, folder)).rejects.toThrow(message)
    expect(left()).toHaveLength(2)
  })

  describe('a start on one (#3321)', () => {
    const REFUSED = { code: 'conversation_gone', message: 'Claude Code has no record of this conversation' }
    const stored = (root: string, under: string, name = `${id}.jsonl`) => {
      mkdirSync(join(root, 'projects', under), { recursive: true })
      writeFileSync(join(root, 'projects', under, name), '{}\n')
    }

    it('is refused before a process starts when no file of it is there, and right after a delete', async () => {
      const spawned: unknown[] = []
      const start = () =>
        new ClaudeAdapter({ ...CLAUDE_CLI, dataRoot: () => config }).createSession(
          { sessionId: 's', cwd: folder, permissionPreset: 'ask', resumeExternalId: id, spawn: (spec) => { spawned.push(spec); throw new Error('no CLI here') } },
          () => {},
        )
      stored(config, 'another-conversation', `${randomUUID()}.jsonl`)
      await expect(start()).rejects.toMatchObject(REFUSED)
      conversation()
      await deleteClaudeSession(id, folder)
      await expect(start()).rejects.toMatchObject(REFUSED)
      expect(spawned).toEqual([])
      conversation()
      await expect(start()).rejects.toThrow('no CLI here')
      expect(spawned).toHaveLength(1)
    })

    it.each<[string, () => void]>([
      ["under the session's folder", () => void conversation()],
      ['just begun, with nothing a list could show of it', () => stored(config, claudeKey(folder))],
      ['under another folder, as after the project moved', () => stored(config, 'elsewhere')],
      ["where the person's settings send Claude Code", () => {
        stored(join(config, 'other'), claudeKey(folder))
        writeFileSync(join(config, 'settings.json'), JSON.stringify({ env: { CLAUDE_CONFIG_DIR: join(config, 'other') } }))
      }],
    ])('goes on when its file is there: %s', async (_where, put) => {
      stored(config, 'another-conversation', `${randomUUID()}.jsonl`)
      await expect(refuseIfGone(id)).rejects.toMatchObject(REFUSED)
      put()
      await expect(refuseIfGone(id)).resolves.toBeUndefined()
    })

    it('is refused when only a folder by its name is left, or a plain file lies among the folders', async () => {
      conversation(folder, id, { transcript: false })
      writeFileSync(join(config, 'projects', '.DS_Store'), '')
      await expect(refuseIfGone(id)).rejects.toMatchObject(REFUSED)
    })

    it.each<[string, () => void]>([
      ['its records are not there at all, as on a drive that is not connected', () => {}],
      ['the folders cannot be read', () => vi.spyOn(files.promises, 'readdir').mockRejectedValue(refusal('EACCES'))],
      ['a file cannot be looked at', () => {
        stored(config, 'any', 'other.jsonl')
        vi.spyOn(files.promises, 'access').mockRejectedValue(refusal('EPERM'))
      }],
      ['the settings cannot be read', () => writeFileSync(join(config, 'settings.json'), '{ not json')],
      ['the config folder is relative', () => vi.stubEnv('CLAUDE_CONFIG_DIR', 'no-such-config')],
      ['its id is none of Claude Code', () => (id = 'c1')],
    ])('goes on when it cannot know: %s', async (_why, set) => {
      set()
      await expect(refuseIfGone(id)).resolves.toBeUndefined()
    })
  })
})
