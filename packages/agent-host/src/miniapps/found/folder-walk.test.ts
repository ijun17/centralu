import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { folderFingerprint, walkCode } from './fingerprint.js'
import { MiniappVersions } from '../runtime/versions.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

let root = ''
let miniapp = ''

beforeEach(() => {
  root = tempRoot('cc-app-walk-')
  miniapp = join(root, 'app')
  mkdirSync(miniapp)
})

afterEach(() => removeTree(root))

const write = (rel: string, text: string) => {
  mkdirSync(dirname(join(miniapp, rel)), { recursive: true })
  writeFileSync(join(miniapp, rel), text)
}

const DEEP = 'a/b/c/d/e/f/g/h/i/j/k/l/deep.mjs'

const measured = (dir: string) => {
  const files: string[] = []
  walkCode(dir, { unreadable: () => {}, dir: () => {}, more: () => {}, file: (r) => void files.push(r) })
  return files
}

describe('one walk over an app folder', () => {
  it('an edit deep inside the folder changes the fingerprint, so it restarts the app', () => {
    write('server.mjs', '// server')
    write(DEEP, 'export const v = 1')
    const before = folderFingerprint(miniapp)
    write(DEEP, 'export const v = 2')
    expect(folderFingerprint(miniapp)).not.toBe(before)
  })

  it('a version keeps and restores a deep file', () => {
    write('server.mjs', '// server')
    write(DEEP, 'export const v = 1')
    const versions = new MiniappVersions(join(root, 'versions'))
    const snap = versions.capture('app', miniapp, 'started')!
    unlinkSync(join(miniapp, DEEP))
    versions.restore('app', snap.id, miniapp)
    expect(readFileSync(join(miniapp, DEEP), 'utf8')).toBe('export const v = 1')
    expect(folderFingerprint(miniapp)).toBe(snap.stamp)
  })

  it('restoring a version leaves alone what it did not hold', () => {
    write('server.mjs', '// v1')
    const versions = new MiniappVersions(join(root, 'versions'))
    const snap = versions.capture('app', miniapp, 'started')!
    write('server.mjs', '// v2')
    write(DEEP, 'export const v = 1')
    versions.restore('app', snap.id, miniapp)
    expect(readFileSync(join(miniapp, 'server.mjs'), 'utf8')).toBe('// v1')
    expect(readFileSync(join(miniapp, DEEP), 'utf8')).toBe('export const v = 1')
  })

  it("the fingerprint measures the app's own code, as deep as an app nests it, never the node_modules, a dot-name or __MACOSX", () => {
    write('centralu.miniapp.json', '{}')
    write('server.mjs', '// server')
    write('ui/index.html', '<p>hi</p>')
    write(DEEP, 'export const v = 1')
    write('.env', 'SECRET=1')
    write('__MACOSX/._server.mjs', '')
    write('node_modules/dep/index.js', '// installed')
    write('lib/node_modules/nested/index.js', '// installed')
    expect(measured(miniapp)).toEqual(['a/b/c/d/e/f/g/h/i/j/k/l/deep.mjs', 'centralu.miniapp.json', 'server.mjs', 'ui/index.html'])
  })
})
