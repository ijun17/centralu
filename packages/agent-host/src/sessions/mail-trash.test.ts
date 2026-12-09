/**
 * A session that goes to the trash leaves the work it held in the mailbox (#1347, docs/plans/mailbox.md §7.7, `partyGone`): what waited for its
 * answer is settled `gone` and each sender is told once, its own unsettled messages are withdrawn, and the trash move is not undone by a
 * mailbox that fails.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { SessionInfo } from '@cc/protocol'
import type { HostMail } from '../mail/port.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'

let world: ReturnType<typeof managerWorld>
let m: HostMail

beforeEach(() => {
  world = managerWorld()
  m = wireHostMail(world.mgr, world.store)
})

const create = async () => (await world.rpc('agents.createSession', { projectId: (await trustedProject(world.rpc, tmpdir())).id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo

describe('deleting a session while it holds work in the mailbox', () => {

  it('a mailbox that fails does not undo the move to the trash, and says so', async () => {
    const worker = await create()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    world.mgr.mail.view.hooks.set({
      sessionGone: () => {
        throw new Error('disk full')
      },
      sessionChanged: () => {},
    })
    await world.rpc('agents.deleteSession', { sessionId: worker.id })
    expect(world.store.trash.isTrashed(worker.id)).toBe(true)
    expect(said.mock.calls.join(' ')).toContain('disk full')
    said.mockRestore()
  })
})

/**
 * The window's archive of a session that looks idle (#1512, `agents.archiveIfAtRest`): the host moves it only when nothing it holds would be
 * lost, and the mailbox is part of that. Restoring does not bring its mail back, so a session that holds a task or a question asks first.
 */
describe('archiving a session that looks idle', () => {
  const archive = (sessionId: string) => world.rpc('agents.archiveIfAtRest', { sessionId }) as Promise<{ archived: boolean; asks?: string[] }>
  const listed = () => world.mgr.table.listSessions().map((s) => s.id)

  it('moves a session that holds no work, and nothing is asked', async () => {
    const worker = await create()
    expect(await archive(worker.id)).toEqual({ archived: true })
    expect(listed()).not.toContain(worker.id)
    expect(world.store.trash.isTrashed(worker.id)).toBe(true)
  })

  it('does not move a session a question waits on either', async () => {
    const asker = await create()
    const worker = await create()
    m.mailbox.send(addressOf(asker.id), { to: addressOf(worker.id), text: 'Review it', needsReply: true })
    const r = await archive(worker.id)
    expect(r.archived).toBe(false)
    expect(r.asks).toEqual(['A message waits for its answer ("Review it"); its sender is told it is gone.'])
    expect(listed()).toContain(worker.id)
  })

  it('says it is not archived, with nothing to name, for a session that is not here', async () => {
    expect(await archive('s-nothing')).toEqual({ archived: false, asks: [] })
  })

  it('asks when the mailbox cannot be read, since what it holds there is not known', async () => {
    const worker = await create()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    world.mgr.mail.view.hooks.set({
      sessionGone: () => {},
      openWork: () => {
        throw new Error('database is locked')
      },
      sessionChanged: () => {},
    })
    const r = await archive(worker.id)
    expect(r.archived).toBe(false)
    expect(r.asks?.join(' ')).toContain('Its mailbox could not be read')
    said.mockRestore()
  })
})
