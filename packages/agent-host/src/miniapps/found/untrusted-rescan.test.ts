import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps } from '../runtime/runtime.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../runtime/test-helpers.js'
import { alive } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const FIXTURE = fileURLToPath(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let fixture = ''
let projRoot = ''
let miniappLogs = ''
let trusted = false
let rt: Miniapps

const starts = (id: string): { pid: number }[] => {
  const f = join(miniappLogs, `${id}.jsonl`)
  if (!existsSync(f)) return []
  return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { t: string; pid: number }).filter((r) => r.t === 'start')
}
const ref = { projectId: 'p1', appId: 'notes' }

beforeEach(() => {
  fixture = tempRoot('cc-apps-trust-')
  projRoot = join(fixture, 'proj')
  miniappLogs = join(fixture, 'fixture-logs')
  for (const d of [join(fixture, 'data'), projRoot, miniappLogs]) mkdirSync(d)
  trusted = false
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes', {
    server: { command: process.execPath, args: [FIXTURE, '--log', join(miniappLogs, 'notes.jsonl'), '--mode', 'normal'] },
  })
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted }],
    dataRoot: join(fixture, 'data'),
    reservedIds: [],
    timing: { idleMs: 60_000, backoffBaseMs: 100, graceMs: 1_500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
})

afterEach(async () => {
  await rt?.dispose()
  await removeTree(fixture)
})

describe('an app auto started in a project never trusted (#839)', () => {
  it('no caller can start it, an auto session included: its tools and its calls are refused, and no process starts', async () => {
    await expect(rt.tools(ref, 'model')).rejects.toThrow("This mini app's project is not trusted")
    expect((await rt.call(ref, 'echo', { text: 'x' }, { kind: 'session', sessionId: 'auto-1' })).status).toBe('rejected')
    rt.refresh()
    expect(starts('notes')).toHaveLength(0)
  })

  it('trust given and then taken away still stops it', async () => {
    trusted = true
    rt.refresh()
    await rt.tools(ref, 'model')
    await until(() => starts('notes').length, (n) => n === 1)
    const pid = starts('notes')[0]!.pid
    trusted = false
    rt.refresh()
    await until(() => alive(pid), (a) => a === false)
  })
})
