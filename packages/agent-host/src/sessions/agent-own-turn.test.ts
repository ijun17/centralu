import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { grokProfile } from '../adapters/grok/index.js'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'
import { acpAdapter, standing, tellsTo, tools } from './message-fate.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))
}

let place: ReturnType<typeof temporaryFolder>
let store: Store
let host: ReturnType<typeof testHost>
let mail: ReturnType<typeof wireHostMail>
let id: string
let asker: string
const events: NormalizedEvent[] = []
const took: string[] = []

beforeEach(async () => {
  place = temporaryFolder('cc-own-turn-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  events.length = 0
  took.length = 0
  store = new Store()
  const adapter = standing(acpAdapter(grokProfile()))
  host = testHost(store, new Map([[adapter.tool, adapter]]), (e) => void events.push(e))
  mail = wireHostMail(host, store)
  tellsTo({ took: (text) => void took.push(text), lost: () => {}, closing: new Map() })
  const project = await trustedProject(host, place.path)
  const session = async () => (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: 'grok' })).id
  ;[id, asker] = [await session(), await session()]
  await settle()
  tools.get(id)!.begins()
  await settle()
})
afterEach(async () => {
  mail.delivery.stop()
  await host.tenure.disposeAll()
  store.close()
  vi.restoreAllMocks()
  place.remove()
})

it("a turn the agent begins itself is work to the host, and its end is the work's end", async () => {
  expect(host.table.sessionOf(id).state).toBe('working')
  tools.get(id)!.end()
  await settle()
  expect(host.table.sessionOf(id).state).toBe('waiting_input')
})

it('mail that wakes waits for its end', async () => {
  mail.mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply: true })
  void mail.delivery.process(addressOf(id))
  await settle()
  expect(took).toEqual([])
  tools.get(id)!.end()
  await settle()
  expect(took).toEqual([expect.stringContaining('fix it')])
})

it('a restart asked for meanwhile waits for its end', async () => {
  const before = host.table.handles.get(id)
  host.restartPolicy.restartAfterTurn.add(id)
  host.restartPolicy.launchSettingsRestartAfterTurn.add(id)
  host.restartPolicy.applyDeferredRestart(id)
  await settle()
  expect(host.table.handles.get(id)).toBe(before)
  tools.get(id)!.end()
  await vi.waitFor(() => expect(host.table.handles.get(id)).not.toBe(before))
})

it('one the provider limits is tried again, as any other turn', async () => {
  tools.get(id)!.limits()
  await settle()
  expect(events.flatMap((e) => (e.type === 'notice' && e.sessionId === id ? [e.label] : []))).toEqual(['retry'])
  expect(host.table.sessionOf(id).state).toBe('working')
})

it('a request to compact in it goes by the size its answers gave', async () => {
  tools.get(id)!.replies(150_000)
  await settle()
  expect(host.table.sessionOf(id).context).toEqual({ used: 150_000, window: 200_000, exactness: 'exact' })
  expect(host.context.compact(id).state).toBe('asked')
})
