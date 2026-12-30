import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SLOW } from '../../../../tooling/test-timing.js'
import { openHost, type HostClient, type Json } from '../../scripts/host-client.mjs'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'

let data = ''
const dirs: string[] = []
let client: (HostClient & { host: { kill: () => boolean } }) | null = null
const seen: Json[] = []
beforeAll(async () => {
  data = tempRoot('cc-host-client-')
  client = await openHost({ env: { CC_DATA_DIR: data }, onEvent: (e) => seen.push(e) })
}, 60_000 * SLOW)
afterAll(async () => {
  client?.ws.close()
  client?.host.kill()
  await removeTree(data)
  for (const d of dirs) await removeTree(d)
})

describe("the smokes' host client", () => {
  it('gives a host a data folder of its own when none is named, and stops it and returns only once both are gone', async () => {
    const persons = tempRoot('cc-host-client-stop-')
    dirs.push(persons)
    vi.stubEnv('CC_DATA_DIR', `${persons}/data`)
    vi.stubEnv('TMPDIR', persons)
    vi.stubEnv('TEMP', persons)
    const own = await openHost()
    vi.unstubAllEnvs()
    const dataFolders = () => realOs().files.readdirSync(persons).filter((n) => n === 'data' || n.startsWith('cc-script-host-'))
    expect(dataFolders()).toEqual([expect.stringMatching(/^cc-script-host-/)])
    await own.stop()
    expect(dataFolders()).toEqual([])
    expect(own.host.exitCode !== null || own.host.signalCode !== null).toBe(true)
  }, 60_000 * SLOW)

  it('starts the host, greets it, and resolves a call with its result', async () => {
    expect(await client?.call('projects.list', {})).toEqual([])
  })

  it('rejects a call with the host\'s own error message', async () => {
    await expect(client?.call('agents.resumeSession', { sessionId: 'no-such-session' })).rejects.toThrow('Session not found: no-such-session')
  })

  it('keeps every event the host sends, hands each to onEvent, and waits for one that has come or never does', async () => {
    const first = await client?.next((e) => e.type === 'update_status', 'update_status')
    expect(first).toMatchObject({ type: 'update_status' })
    expect(client?.events).toEqual(seen)
    await expect(client?.next((e) => e.type === 'no_such_event', 'no_such_event', 50)).rejects.toThrow('no no_such_event in 50 ms')
  })
})
