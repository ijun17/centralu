import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { NO_GIT } from './no-git.test-helpers.js'

vi.mock('../../os/exec.js', () => ({ execText: async () => ({ stdout: 'codex-cli 0.147.0\n', stderr: '' }) }))

vi.mock('../../env-path.js', () => ({ whichTool: () => '/usr/local/bin/codex' }))

const { CodexAdapter } = await import('./index.js')


describe('the settings folder codex detect() looks at', () => {
  const dirs: string[] = []
  const temp = (prefix: string) => {
    const d = tempRoot(prefix)
    dirs.push(d)
    return d
  }
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTree(d)
  })

  it('treats an auth.json inside CODEX_HOME as being logged in', async () => {
    const home = temp('codex-home-')
    writeFileSync(join(home, 'auth.json'), '{}')
    vi.stubEnv('CODEX_HOME', home)

    expect(await new CodexAdapter({ git: NO_GIT }).detect()).toMatchObject({ installed: true, loggedIn: true, setup: { state: 'ready' } })
  })

  it('when CODEX_HOME is empty, not logged in even if the real home has an auth.json (must look at the same place as the CLI)', async () => {
    vi.stubEnv('CODEX_HOME', temp('codex-home-empty-'))

    const d = await new CodexAdapter({ git: NO_GIT }).detect()

    expect(d).toMatchObject({ installed: true, loggedIn: false, setup: { state: 'signed_out', signIn: 'terminal', ways: [{ needs: 'browser' }, { needs: 'code' }, { needs: 'key' }] } })
    expect(d.detail).toContain('login required')
  })

  it('treats an empty string as unset — falls back to the home folder', async () => {
    const home = temp('codex-user-home-')
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'auth.json'), '{}')
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    expect(homedir()).toBe(home)
    vi.stubEnv('CODEX_HOME', '   ')

    expect(await new CodexAdapter({ git: NO_GIT }).detect()).toMatchObject({ tool: 'codex', installed: true, loggedIn: true })
  })
})
