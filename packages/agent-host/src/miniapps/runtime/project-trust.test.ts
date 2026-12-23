import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps } from './runtime.js'
import { PROJECT_MINIAPPS, plantMiniapp } from './test-helpers.js'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const { env, files, paths } = realOs()
const { join } = paths.path
const MINIAPP = paths.fromFileUrl(new URL('./test-fixtures/env-app.mjs', import.meta.url))
const server = { server: { command: env.execPath, args: [MINIAPP, '--env', 'API_KEY'] } }

let root = ''
let dataRoot = ''
let rt: Miniapps | undefined

function make(projects: { id: string; path: string; trusted: boolean }[]): Miniapps {
  rt = new Miniapps({
    projects: () => projects,
    dataRoot,
    reservedIds: ['control'],
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

beforeEach(() => {
  root = tempRoot('cc-apps-project-trust-')
  dataRoot = join(root, 'data')
  files.mkdirSync(dataRoot)
})

afterEach(async () => {
  await rt?.dispose()
  rt = undefined
  await removeTree(root)
})

describe('an app inside a project', () => {
  it("a project app follows its project's trust: untrusted, it does not start; trusted, it runs", async () => {
    const untrusted = join(root, 'p-untrusted')
    const trusted = join(root, 'p-trusted')
    plantMiniapp(join(untrusted, ...PROJECT_MINIAPPS), 'held', server)
    plantMiniapp(join(trusted, ...PROJECT_MINIAPPS), 'runs', server)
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
