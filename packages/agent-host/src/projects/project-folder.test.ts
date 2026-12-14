import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeProjectFolder, projectFolderTarget, projectsHome } from './project-folder.js'

describe('the default location of a new project', () => {
  it('is ~/Centralu/projects on macOS and on Linux (WSL included), whatever the Desktop is called', () => {
    expect(projectsHome('darwin', '/Users/me', {})).toBe('/Users/me/Centralu/projects')
    expect(projectsHome('linux', '/home/me', { XDG_CONFIG_HOME: '/cfg' })).toBe('/home/me/Centralu/projects')
  })

  it('is %USERPROFILE%\\Centralu\\projects on Windows, in Windows path terms on any machine', () => {
    expect(projectsHome('win32', 'C:\\x', { USERPROFILE: 'C:\\Users\\me' })).toBe('C:\\Users\\me\\Centralu\\projects')
    expect(projectsHome('win32', 'C:\\Users\\me', {})).toBe('C:\\Users\\me\\Centralu\\projects')
  })
})

describe('making the folder', () => {
  it('makes ~/Centralu/projects on first use, then the project in it', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'cc-pfold-')))
    try {
      const target = projectFolderTarget({ name: 'game' }, projectsHome(process.platform, home, { USERPROFILE: home }))
      expect(target.isDefault).toBe(true)
      makeProjectFolder(target)
      expect(readdirSync(home)).toEqual(['Centralu'])
      expect(readdirSync(join(home, 'Centralu'))).toEqual(['projects'])
      expect(readdirSync(join(home, 'Centralu', 'projects'))).toEqual(['game'])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('refuses a name taken between the check and the making, and leaves what is there alone', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-pfold-')))
    try {
      const target = projectFolderTarget({ name: 'race' }, join(root, 'Centralu'))
      mkdirSync(target.path, { recursive: true })
      writeFileSync(join(target.path, 'keep.txt'), 'mine')
      expect(() => makeProjectFolder(target)).toThrow(/already in/)
      expect(readdirSync(target.path)).toEqual(['keep.txt'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
