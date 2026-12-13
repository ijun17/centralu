import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../packages/agent-host/src/temp-dir.test-helpers.js'
import { temporaryCodexHome } from '../scripts/frames-record-kit.mjs'

let root = ''
let real = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cc-frames-kit-'))
  const persons = join(root, 'person-codex')
  mkdirSync(persons)
  real = join(persons, 'auth.json')
  writeFileSync(real, 'token-1')
  vi.stubEnv('CODEX_HOME', persons)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await removeTree(root)
})

describe('the Codex settings folder of a recording run', () => {
  it('runs Codex on a copy of the sign-in in a folder of its own, so none of the person\'s settings, skills or threads is read or written', () => {
    const run = join(root, 'run')
    mkdirSync(run)
    temporaryCodexHome(run)
    expect(process.env.CODEX_HOME).toBe(join(run, 'codex-home'))
    expect(readFileSync(join(run, 'codex-home', 'auth.json'), 'utf8')).toBe('token-1')
  })

  it('puts a sign-in that Codex refreshed back into the person\'s file, which would otherwise keep a token Codex no longer accepts', () => {
    const run = join(root, 'run')
    mkdirSync(run)
    const home = temporaryCodexHome(run)
    writeFileSync(join(run, 'codex-home', 'auth.json'), 'token-2')
    home.finish()
    expect(readFileSync(real, 'utf8')).toBe('token-2')
  })

  it('leaves the person\'s file as it is when another Codex refreshed it meanwhile, since its token is the newer one', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = join(root, 'run')
    mkdirSync(run)
    const home = temporaryCodexHome(run)
    writeFileSync(join(run, 'codex-home', 'auth.json'), 'token-2')
    writeFileSync(real, 'token-3')
    home.finish()
    expect(readFileSync(real, 'utf8')).toBe('token-3')
  })
})
