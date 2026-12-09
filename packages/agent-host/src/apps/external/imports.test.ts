import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps, type AppRef } from './runtime.js'
import { IMPORTS_FILE, PROJECT_APPS, plantApp, plantImportedApp } from './test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

/**
 * Apps an earlier build imported (M4 E-3), now that the review gate is gone (owner, 12-07): a user-folder app is trusted
 * because the person put it there, so the marks that build kept in `app-imports.json` are left unread. A project app
 * follows its project's trust, as before.
 */

const APP = fileURLToPath(new URL('./test-fixtures/env-app.mjs', import.meta.url))
const server = { server: { command: process.execPath, args: [APP, '--env', 'API_KEY'] } }

let root = ''
let dataRoot = ''
let rt: ExternalApps | undefined

const userRef = (appId: string): AppRef => ({ projectId: null, appId })

function make(projects: { id: string; path: string; trusted: boolean }[] = []): ExternalApps {
  rt = new ExternalApps({
    projects: () => projects,
    dataRoot,
    reservedIds: ['control'],
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

beforeEach(() => {
  root = tempRoot('cc-apps-earlier-import-')
  dataRoot = join(root, 'data')
  mkdirSync(dataRoot)
})

afterEach(async () => {
  await rt?.dispose()
  rt = undefined
  await removeTree(root)
})

describe('an app an earlier build imported', () => {
  it('a user-folder app an earlier build marked imported and not enabled now runs unasked (the accepted consequence of the gate going)', async () => {
    plantImportedApp(dataRoot, 'notes', server)
    const marks = readFileSync(join(dataRoot, IMPORTS_FILE), 'utf8')
    const apps = make()
    const app = apps.list().find((a) => a.appId === 'notes' && a.projectId === null)
    expect(app).toMatchObject({ status: 'stopped', error: null })
    expect(app).not.toHaveProperty('imported')
    expect((await apps.call(userRef('notes'), 'env', {}, { kind: 'view' })).status).toBe('ok')
    // Left unread: neither rewritten nor moved aside
    expect(readFileSync(join(dataRoot, IMPORTS_FILE), 'utf8')).toBe(marks)
  })

  it('a marks file that does not parse holds nothing and is left where it is', () => {
    plantApp(join(dataRoot, 'apps'), 'mine', server)
    writeFileSync(join(dataRoot, IMPORTS_FILE), '{"mine": ')
    const apps = make()
    expect(apps.list().find((a) => a.appId === 'mine')?.status).toBe('stopped')
    expect(readdirSync(dataRoot).filter((n) => n.startsWith(`${IMPORTS_FILE}.`))).toEqual([])
    expect(existsSync(join(dataRoot, IMPORTS_FILE))).toBe(true)
  })

  it("a project app still follows its project's trust: untrusted, it does not start; trusted, it runs", async () => {
    const untrusted = join(root, 'p-untrusted')
    const trusted = join(root, 'p-trusted')
    plantApp(join(untrusted, ...PROJECT_APPS), 'held', server)
    plantApp(join(trusted, ...PROJECT_APPS), 'runs', server)
    const apps = make([
      { id: 'p1', path: untrusted, trusted: false },
      { id: 'p2', path: trusted, trusted: true },
    ])
    expect(apps.list().find((a) => a.appId === 'held')?.status).toBe('untrusted')
    expect((await apps.call({ projectId: 'p1', appId: 'held' }, 'env', {}, { kind: 'view' })).status).toBe('rejected')
    expect(apps.list().find((a) => a.appId === 'runs')?.status).toBe('stopped')
    expect((await apps.call({ projectId: 'p2', appId: 'runs' }, 'env', {}, { kind: 'view' })).status).toBe('ok')
  })
})
