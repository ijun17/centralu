import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realOs } from '../../os/real.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { Miniapps } from './runtime.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from './test-helpers.js'

useWarmProcessTable()

const { files, paths, env } = realOs()
const { join } = paths.path

const FIXTURE = new URL('./test-fixtures/env-app.mjs', import.meta.url).href
const NEVER_MS = 60 * 60_000
const ref = { projectId: 'p1', appId: 'notes' }

type Inside = {
  watchers: { onChange(key: string, dirs: string[]): void }
  reflector: { quietTimers: Map<string, unknown>; reloading: Map<string, unknown> }
}

let fixture = ''
let notes = ''
let rt: Miniapps

const inside = () => rt as unknown as Inside
const ranFile = () => join(fixture, 'ran')
const ran = () => (files.existsSync(ranFile()) ? files.readFileSync(ranFile(), 'utf8').split('\n').filter(Boolean) : [])
const starts = (count: number) => until(ran, (versions) => versions.length === count)
const save = (version: string) => files.writeFileSync(join(notes, 'version.txt'), version)
const letStart = (...numbers: number[]) => {
  for (const n of numbers) files.writeFileSync(join(fixture, `start-${n}`), '')
}
const settled = () => until(() => inside().reflector.quietTimers.size + inside().reflector.reloading.size, (n) => n === 0)

function make(atStart = ''): void {
  const wrapper = join(fixture, 'held-app.mjs')
  files.writeFileSync(
    wrapper,
    [
      "import { appendFileSync, existsSync, readFileSync } from 'node:fs'",
      `const ran = ${JSON.stringify(ranFile())}`,
      "appendFileSync(ran, readFileSync('version.txt', 'utf8') + '\\n')",
      "const start = readFileSync(ran, 'utf8').trim().split('\\n').length",
      atStart,
      `while (!existsSync(${JSON.stringify(join(fixture, 'start-'))} + start)) await new Promise((r) => setTimeout(r, 20))`,
      `await import(${JSON.stringify(FIXTURE)})`,
    ].join('\n'),
  )
  const project = join(fixture, 'proj')
  notes = plantMiniapp(join(project, ...PROJECT_MINIAPPS), 'notes', { server: { command: env.execPath, args: [wrapper] } })
  save('1')
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: project, trusted: true }],
    dataRoot: join(fixture, 'data'),
    reservedIds: [],
    watchFlushMs: NEVER_MS,
    timing: { idleMs: NEVER_MS, graceMs: 1_000, reloadQuietMs: 300, probeTimeoutMs: 60_000, connectTimeoutMs: 60_000 },
  })
  rt.refresh()
}

beforeEach(() => {
  fixture = tempRoot('cc-app-edit-during-start-')
  files.mkdirSync(join(fixture, 'data'))
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(fixture)
})

describe('a mini app folder that changes during a start (#3172)', () => {
  it('starts it once more, with the edit', async () => {
    make()
    const first = rt.tools(ref)
    await starts(1)
    save('2')
    letStart(1, 2)
    await first
    await settled()
    expect(ran()).toEqual(['1', '2'])
  })

  it('starts an app that writes a log at each start once more after its first start only', async () => {
    make("appendFileSync('start.log', 'started\\n')")
    letStart(1, 2, 3, 4)
    await rt.tools(ref)
    await settled()
    expect(ran()).toHaveLength(2)
    for (const count of [3, 4]) {
      await rt.restart(ref)
      await rt.tools(ref)
      await settled()
      expect(ran()).toHaveLength(count)
    }
  })

  it('does not start it a third time for an edit during the second start, which the next edit loads', async () => {
    make()
    const first = rt.tools(ref)
    await starts(1)
    save('2')
    letStart(1)
    await first
    await starts(2)
    save('3')
    letStart(2, 3)
    await settled()
    expect(ran()).toEqual(['1', '2'])
    files.writeFileSync(join(notes, 'other.txt'), '')
    inside().watchers.onChange('p1', [[...PROJECT_MINIAPPS, 'notes'].join('/')])
    await starts(3)
    await settled()
    expect(ran()).toEqual(['1', '2', '3'])
  })
})
