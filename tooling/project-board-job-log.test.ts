import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { removeFakeDir } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { endLeftoverFakes, fakeGh, type FakeGh } from './fake-gh.test-helpers.js'
import { SLOW } from './test-timing.js'

const GITHUB = fileURLToPath(new URL('../.centralu/apps/project-board/github.mjs', import.meta.url))

const ANSWER = String.raw`
if (st.oldGh && args.includes('--allow-escape-sequences')) { process.stderr.write('unknown flag: --allow-escape-sequences\n'); process.exit(1) }
if (st.failWith) { process.stderr.write(st.failWith + '\n'); process.exit(1) }
process.stdout.write('the log')
`

let root = ''
let gh: FakeGh
afterEach(async () => {
  vi.unstubAllEnvs()
  if (root) await removeFakeDir(root)
  root = ''
})
afterAll(() => {
  endLeftoverFakes()
}, 60_000 * SLOW)

async function readJobLog(): Promise<(repo: string, jobId: number | string) => Promise<string>> {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-board-job-log-')))
  gh = fakeGh(root, ANSWER, { inProcess: true })
  vi.resetModules()
  for (const [k, v] of Object.entries(gh.env())) vi.stubEnv(k, v)
  return ((await import(/* @vite-ignore */ `${GITHUB}?t=${Math.random()}`)) as { readJobLog: (repo: string, jobId: number | string) => Promise<string> }).readJobLog
}

describe('a job log read through gh', { timeout: 60_000 * SLOW }, () => {
  it('asks gh to print a coloured log, since gh 2.8x refuses a response with terminal escape sequences without the flag', async () => {
    const read = await readJobLog()
    expect(await read('o/r', 7)).toBe('the log')
    expect(gh.calls().map((c) => c.args)).toEqual([['api', '--allow-escape-sequences', 'repos/o/r/actions/jobs/7/logs']])
  })

  it('asks again without the flag when an older gh does not know it', async () => {
    const read = await readJobLog()
    gh.setState({ oldGh: true })
    expect(await read('o/r', 7)).toBe('the log')
    expect(gh.calls().map((c) => c.args)).toEqual([
      ['api', '--allow-escape-sequences', 'repos/o/r/actions/jobs/7/logs'],
      ['api', 'repos/o/r/actions/jobs/7/logs'],
    ])
  })

  it('takes the HTTP status from what gh printed, never from the command line, whose arguments may quote any status', async () => {
    const read = await readJobLog()
    gh.setState({ failWith: 'gh: something unrelated broke' })
    expect(await read('o/r', 'HTTP 502').catch((e: unknown) => e)).toMatchObject({ kind: 'github', status: 0 })
    gh.setState({ failWith: 'gh: HTTP 503: unavailable' })
    expect(await read('o/r', 7).catch((e: unknown) => e)).toMatchObject({ status: 503 })
  })
})
