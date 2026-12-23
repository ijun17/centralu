import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MiniappInfo } from '@cc/protocol'
import { MANIFEST_FILE, MANIFEST_VERSION } from '../rules/manifest.js'
import { Miniapps, type MiniappRef } from './runtime.js'
import { MiniappVersions, VERSIONS_KEPT, VERSIONS_REL } from './versions.js'
import { until } from './test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const MINIAPP = fileURLToPath(new URL('./test-fixtures/env-app.mjs', import.meta.url))

let root = ''
let dataRoot = ''
let rt: Miniapps

const ref: MiniappRef = { projectId: 'ver', appId: 'ver' }
const miniappDir = () => join(root, 'own', 'ver')
const info = () => (rt.list() as MiniappInfo[]).find((a) => a.appId === 'ver')
const manifest = (over: Record<string, unknown> = {}) => ({
  manifestVersion: MANIFEST_VERSION,
  id: 'ver',
  name: 'Versioned',
  version: '1.0.0',
  description: 'a root mini app with versions',
  server: { command: process.execPath, args: [MINIAPP] },
  ...over,
})
const write = (rel: string, text: string) => {
  const p = join(miniappDir(), rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text)
}
const running = async () => {
  const out = await rt.call(ref, 'version', {}, { kind: 'view' })
  return out.result?.content.map((c) => (c.type === 'text' ? c.text : '')).join('') ?? `(${out.status}: ${out.error})`
}
const startAgain = async () => {
  await rt.restart(ref)
  return running()
}

function make() {
  rt = new Miniapps({
    projects: () => [{ id: 'ver', path: miniappDir(), trusted: true }],
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, graceMs: 500, backoffBaseMs: 10, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

beforeEach(() => {
  root = tempRoot('cc-apps-versions-')
  dataRoot = join(root, 'data')
  mkdirSync(dataRoot)
  mkdirSync(miniappDir(), { recursive: true })
  writeFileSync(join(miniappDir(), MANIFEST_FILE), JSON.stringify(manifest(), null, 2))
  write('version.txt', 'v1')
})

afterEach(async () => {
  await rt?.dispose()
  await removeTree(root)
})

describe('a version is captured when the code changes and starts', () => {
  it('one version at first start, unchanged after starting again with the same code, one more version for changed code — only the most recent 5 are kept', async () => {
    make()
    expect(rt.snapshots(ref)).toEqual([])
    expect(await running()).toBe('v1')
    expect(rt.snapshots(ref)).toEqual([expect.objectContaining({ reason: 'started', current: true, files: 2 })])

    expect(await startAgain()).toBe('v1')
    expect(rt.snapshots(ref)).toHaveLength(1)

    write('version.txt', 'v2')
    expect(rt.snapshots(ref)).toHaveLength(1)
    expect(rt.snapshots(ref)[0]!.current).toBe(false)
    expect(await startAgain()).toBe('v2')
    const two = rt.snapshots(ref)
    expect(two).toHaveLength(2)
    expect(two.map((s) => s.current)).toEqual([true, false])

    for (const v of ['v3', 'v4', 'v5', 'v6', 'v7']) {
      write('version.txt', v)
      expect(await startAgain()).toBe(v)
    }
    const kept = rt.snapshots(ref)
    expect(kept).toHaveLength(VERSIONS_KEPT)
    expect(readdirSync(join(dataRoot, VERSIONS_REL, 'ver', 'ver')).filter((n) => !n.startsWith('.'))).toHaveLength(VERSIONS_KEPT)
    const versions: string[] = []
    for (const s of kept) {
      rt.restoreVersion(ref, s.id)
      versions.push(readFileSync(join(miniappDir(), 'version.txt'), 'utf8'))
    }
    expect(versions).toEqual(['v7', 'v6', 'v5', 'v4', 'v3'])
  })

  it('versions live outside the app folder, and dot-names and node_modules are never captured', async () => {
    write('.env', 'SECRET=1')
    write('node_modules/dep/index.js', '// dep')
    write('ui/index.html', '<p>v1</p>')
    make()
    await running()
    const [snap] = rt.snapshots(ref)
    const files = join(dataRoot, VERSIONS_REL, 'ver', 'ver', snap!.id, 'files')
    expect(readdirSync(files, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).sort()).toEqual([MANIFEST_FILE, 'ui', 'ui/index.html', 'version.txt'])
    expect(readdirSync(miniappDir())).not.toContain(VERSIONS_REL)
  })
})

describe('restore', () => {
  it('writes the version\'s files back (a file not in the version stays: a root mini app\'s folder may hold the person\'s own), a running app starts again with that code, and the code right before the restore is also kept as a version', async () => {
    make()
    expect(await running()).toBe('v1')
    const v1 = rt.snapshots(ref)[0]!
    write('version.txt', 'v2')
    write('extra.mjs', '// added in v2')
    write('.keep', 'not code')
    write('node_modules/dep/index.js', '// installed')
    expect(await startAgain()).toBe('v2')
    write('version.txt', 'v3')

    const back = rt.restoreVersion(ref, v1.id)
    expect(back.appId).toBe('ver')
    expect(readFileSync(join(miniappDir(), 'version.txt'), 'utf8')).toBe('v1')
    expect(existsSync(join(miniappDir(), 'extra.mjs'))).toBe(true)
    expect(readFileSync(join(miniappDir(), '.keep'), 'utf8')).toBe('not code')
    expect(existsSync(join(miniappDir(), 'node_modules', 'dep', 'index.js'))).toBe(true)
    await until(() => info()?.status, (s) => s === 'running')
    expect(await running()).toBe('v1')

    const after = rt.snapshots(ref)
    expect(after.find((s) => s.reason === 'before restore')).toBeDefined()
    rt.restoreVersion(ref, after.find((s) => s.reason === 'before restore')!.id)
    expect(readFileSync(join(miniappDir(), 'version.txt'), 'utf8')).toBe('v3')
    expect(await running()).toBe('v3')
  })

  it('an app stopped after failing repeatedly also starts again once restored — it is the code the person chose', async () => {
    make()
    expect(await running()).toBe('v1')
    const good = rt.snapshots(ref)[0]!
    writeFileSync(join(miniappDir(), MANIFEST_FILE), JSON.stringify(manifest({ server: { command: process.execPath, args: [MINIAPP, '--require-env'] } })))
    rt.refresh()
    for (let i = 0; i < 3; i++) await running()
    await until(() => info()?.status, (s) => s === 'failed')
    rt.restoreVersion(ref, good.id)
    expect(info()?.status).not.toBe('failed')
    expect(await running()).toBe('v1')
  })

  it('rejects a missing version and a project app — a project app\'s versions are git', () => {
    make()
    expect(() => rt.restoreVersion(ref, 'nope')).toThrow('That version is no longer kept')
    expect(() => rt.restoreVersion({ projectId: 'p1', appId: 'ver' }, 'x')).toThrow("A project mini app's versions are its git history; restore it with git")
    expect(() => rt.snapshots({ projectId: 'p1', appId: 'ver' })).toThrow('Project mini apps are versioned by git')
  })
})

describe('version records another build left (#384)', () => {
  it('a record without an id and time is skipped, a newer one with extra fields is listed, the list never throws', async () => {
    const root = tempRoot('cc-vermeta-')
    try {
      const put = (name: string, text: string) => {
        mkdirSync(join(root, 'app', name), { recursive: true })
        writeFileSync(join(root, 'app', name, 'meta.json'), text)
      }
      const newer = { id: 'v2', at: 2, stamp: 's', files: 1, bytes: 1, reason: 'started', signedBy: 'later-build' }
      put('v1', JSON.stringify({ id: 'v1', at: 1, stamp: 's', files: 1, bytes: 1, reason: 'started' }))
      put('v2', JSON.stringify(newer))
      put('v3', 'null')
      put('v4', JSON.stringify({ stamp: 's' }))
      put('v5', '{')
      expect(new MiniappVersions(root).list('app').map((v) => v.id)).toEqual(['v2', 'v1'])
      expect(new MiniappVersions(root).list('app')[0]).toEqual(newer)
    } finally {
      await removeTree(root)
    }
  })
})
