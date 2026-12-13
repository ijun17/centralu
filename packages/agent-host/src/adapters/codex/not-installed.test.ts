import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './index.js'
import { NO_GIT } from './no-git.test-helpers.js'

describe.skipIf(process.platform !== 'win32')('codex that is not installed', () => {
  let root = ''
  afterEach(async () => {
    vi.unstubAllEnvs()
  })

  it('fails to start, and the codex.exe in the project never runs', async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-codex-none-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    try {
      linkSync(process.execPath, join(project, 'codex.exe'))
    } catch {
      copyFileSync(process.execPath, join(project, 'codex.exe'))
    }
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'app-server'), "require('node:fs').writeFileSync('planted-ran', 'yes')\n")
    vi.stubEnv('PATH', bin)
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined)
    await expect(new CodexAdapter({ git: NO_GIT }).listExternalSessions(project, 5)).rejects.toThrow()
    expect(existsSync(join(project, 'planted-ran'))).toBe(false)
  })
})
