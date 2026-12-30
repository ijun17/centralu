import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claudeKey } from '../packages/agent-host/src/adapters/claude/folder-records.js'
import { removeTree } from '../packages/agent-host/src/temp-dir.test-helpers.js'
import { claudeOnTheRealFolder, removeClaudeConversations, temporaryCodexHome } from '../scripts/frames-record-kit.mjs'

let root = ''
let persons = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cc-frames-kit-'))
  persons = join(root, 'person')
  mkdirSync(persons)
  for (const name of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR']) vi.stubEnv(name, persons)
  for (const name of ['CC_RECORD_PROVIDER_KEY', 'DISABLE_AUTOUPDATER', 'ENABLE_CLAUDEAI_MCP_SERVERS']) vi.stubEnv(name, undefined)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTree(root)
})

describe('what a recording run does with the person\'s sign-in', () => {
  it('gives Codex a folder of its own with no sign-in in it, since a copy could renew the token and sign the person out', () => {
    writeFileSync(join(persons, 'auth.json'), 'token-1')
    const run = join(root, 'run')
    temporaryCodexHome(run, 'http://127.0.0.1:1/v1')
    const home = join(run, 'codex-home')
    expect(process.env.CODEX_HOME).toBe(home)
    expect(readdirSync(home)).toEqual(['config.toml'])
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('base_url = "http://127.0.0.1:1/v1"')
    expect(readdirSync(persons)).toEqual(['auth.json'])
  })

  it('leaves Claude Code on the person\'s own folder, and removes from it only the conversations of the folder the run worked in', async () => {
    writeFileSync(join(persons, '.credentials.json'), 'token-1')
    const [ran, other] = [join(root, 'ran'), join(root, 'other')]
    for (const cwd of [ran, other]) mkdirSync(join(persons, 'projects', claudeKey(cwd)), { recursive: true })
    claudeOnTheRealFolder()
    await removeClaudeConversations(ran)
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(persons)
    expect(process.env.DISABLE_AUTOUPDATER).toBe('1')
    expect(readdirSync(join(persons, 'projects'))).toEqual([claudeKey(other)])
    expect(readFileSync(join(persons, '.credentials.json'), 'utf8')).toBe('token-1')
  })
})
