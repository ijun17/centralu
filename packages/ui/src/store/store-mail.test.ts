/**
 * The mailbox in the store (design §8): a copy the host's news keeps current; a mail opened in the Inbox is read for the person; the
 * person's reply and Done go to the host and say why it refuses. Ports go through `MockPlatform`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// eslint-disable-next-line no-restricted-imports -- tests are contractually required to use MockPlatform instead of ad-hoc mocking (see the header of platform/src/mock/index.ts)
import { MockPlatform, mockSessionParty } from '@cc/platform/mock'
import { notifyPolicyOf } from '@cc/protocol/client'
import { useStore } from './store.js'
import { mailWaiting } from './mail.js'
import { resetStore } from './store.test-helpers.js'

beforeEach(resetStore)

const worker = mockSessionParty('s1', 'Parser')

/** A store attached to a mock, as the app attaches one: its events reach `dispatchEvent` */
function attached() {
  const platform = new MockPlatform()
  useStore.setState({ platform })
  platform.agents.subscribe((e) => useStore.getState().dispatchEvent(e))
  return platform
}

describe('the list', () => {
  it('is read, kept current by the host’s news, and counts the mail that waits on the person’s reply, read or not', async () => {
    const platform = attached()
    await useStore.getState().loadMail()
    expect(useStore.getState().mail).toEqual({ waiting: [], feed: [], older: false })
    expect(mailWaiting(useStore.getState().mail)).toBe(0)

    const note = platform.seedMail({ from: worker, body: 'Fixed it.', needsReply: false })
    const asked = platform.seedMail({ from: worker, body: 'main or release?' })
    await vi.waitFor(() => expect(useStore.getState().mail?.feed.map((m) => m.id)).toEqual([asked, note]))
    expect(mailWaiting(useStore.getState().mail)).toBe(1)

    await useStore.getState().openMail(asked)
    await vi.waitFor(() => expect(useStore.getState().mail?.waiting[0]?.unread).toBe(false))
    expect(mailWaiting(useStore.getState().mail)).toBe(1)
  })

  it('stays what it was, quietly, when the host has no mailbox', async () => {
    const platform = new MockPlatform()
    platform.mail.inbox = async () => {
      throw new Error('Unknown method: mail.inbox')
    }
    useStore.setState({ platform })
    await useStore.getState().loadMail()
    expect(useStore.getState().mail).toBeNull()
    expect(useStore.getState().toast).toBeNull()
  })

  it('pages Everything back, and keeps every page read when the host’s news reads the list again', async () => {
    const platform = attached()
    const ids = Array.from({ length: 55 }, (_, i) => platform.seedMail({ from: worker, body: `m${i}`, needsReply: false }))
    await useStore.getState().loadMail()
    expect(useStore.getState().mail).toMatchObject({ older: true })
    expect(useStore.getState().mail?.feed).toHaveLength(50)
    await useStore.getState().loadOlderMail()
    expect(useStore.getState().mail?.feed.map((m) => m.id)).toEqual([...ids].reverse())
    expect(useStore.getState().mail?.older).toBe(false)
    platform.seedMail({ from: worker, body: 'one more', needsReply: false })
    await vi.waitFor(() => expect(useStore.getState().mail?.feed).toHaveLength(56))
  })

  it('Tasks (#1577): nothing until the host answers; a link that fails the first read leaves it unread; a host that refuses lists none; a later failed read keeps the list; coming back to a host clears it', async () => {
    const platform = new MockPlatform()
    await useStore.getState().attach(platform)
    expect(useStore.getState().mailTasks).toBeNull()
    const real = platform.mail.tasks
    // The link drops before the answer (the web client's `connection_lost`): no answer, so not "No tasks"
    platform.mail.tasks = async () => {
      throw Object.assign(new Error('Connection lost before an answer came'), { code: 'connection_lost' })
    }
    await useStore.getState().loadTasks()
    expect(useStore.getState().mailTasks).toBeNull()
    platform.mail.tasks = real
    platform.mockMail.knowsTasks = false
    await useStore.getState().loadTasks()
    expect(useStore.getState().mailTasks).toEqual({ tasks: [], capped: null, unreached: [] })
    platform.mockMail.knowsTasks = true
    platform.seedTask({ subject: 'Port the docs', owner: worker, assignee: mockSessionParty('s2', 'Docs') })
    // A hub names the linked machine whose work it could not read (#2268)
    platform.mockMail.tasksUnreached = [{ machineId: 'm1', name: 'Box' }]
    await useStore.getState().loadTasks()
    expect(useStore.getState().mailTasks?.tasks.map((t) => t.subject)).toEqual(['Port the docs'])
    expect(useStore.getState().mailTasks?.unreached).toEqual([{ machineId: 'm1', name: 'Box' }])
    platform.mail.tasks = async () => {
      throw new Error('link down')
    }
    await useStore.getState().loadTasks()
    expect(useStore.getState().mailTasks?.tasks).toHaveLength(1)
    // What it listed may be another host's: a reconnect starts it over
    platform.setConnectionState('disconnected')
    platform.setConnectionState('connected')
    expect(useStore.getState().mailTasks).toBeNull()
  })

  it('a news that comes while it is being read asks for one more read, not one each', async () => {
    const platform = new MockPlatform()
    let reads = 0
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const real = platform.mail.inbox
    platform.mail.inbox = async (before) => {
      reads++
      if (reads === 1) await held
      return real(before)
    }
    useStore.setState({ platform })
    const first = useStore.getState().loadMail()
    void useStore.getState().loadMail()
    void useStore.getState().loadMail()
    release()
    await first
    expect(reads).toBe(2)
  })
})

describe('a mail in the Inbox', () => {
  it('opens with the one it answers and its replies, takes the person’s reply, and is read again with it', async () => {
    const platform = attached()
    const first = platform.seedMail({ from: worker, body: 'Fixed it.', needsReply: false })
    const asked = platform.seedMail({ from: worker, body: 'Merge it?', replyTo: first })
    await useStore.getState().openMail(asked)
    expect(useStore.getState().mailOpen).toMatchObject({ mail: { id: asked, unread: false }, answers: { id: first }, replies: [] })
    expect(await useStore.getState().answerMail(asked, 'yes')).toBe(true)
    await vi.waitFor(() => expect(useStore.getState().mailOpen).toMatchObject({ mail: { needsReply: false, answered: true }, replies: [{ body: 'yes', sender: { kind: 'person' } }] }))
    await vi.waitFor(() => expect(mailWaiting(useStore.getState().mail)).toBe(0))
    useStore.getState().closeMail()
    expect(useStore.getState().mailOpen).toBeNull()
  })

  it('a pick sends its number, and a mail answered with words picks none of its choices', async () => {
    const platform = attached()
    const asked = platform.seedMail({ from: worker, body: 'Which?', choices: ['main', 'dev'] })
    const spy = vi.spyOn(platform.mail, 'answer')
    expect(await useStore.getState().answerMail(asked, 'dev', 2)).toBe(true)
    expect(spy).toHaveBeenCalledWith(asked, 'dev', 2)
  })

  it('Done takes it off the list without a reply, and the host’s refusal is toasted in its own words', async () => {
    const platform = attached()
    const asked = platform.seedMail({ from: worker, body: 'Merge it?' })
    await useStore.getState().loadMail()
    expect(await useStore.getState().doneMail(asked)).toBe(true)
    await vi.waitFor(() => expect(useStore.getState().mail?.waiting).toEqual([]))
    expect(await useStore.getState().doneMail('mock.m_gone')).toBe(false)
    expect(useStore.getState().toast).toBe('There is no mail mock.m_gone.')
    // A failure that is no answer of the host's says what was tried
    platform.mail.done = async () => {
      throw new Error('link down')
    }
    expect(await useStore.getState().doneMail(asked)).toBe(false)
    expect(useStore.getState().toast).toBe('Could not mark that done: link down')
  })

  it('says what failed when a mail cannot be opened', async () => {
    attached()
    await useStore.getState().openMail('mock.m_gone')
    expect(useStore.getState().mailOpen).toBeNull()
    expect(useStore.getState().toast).toBe('Could not open this mail: There is no mail mock.m_gone.')
  })
})

describe('a mail line folded open in a conversation (#2333)', () => {
  it('reads the delivered mails, counts the ones not kept, and reads nothing for the person', async () => {
    const platform = attached()
    const between = platform.seedMail({ from: worker, to: mockSessionParty('s2', 'Docs'), body: 'The draft is ready.', needsReply: false })
    const read = await useStore.getState().readDeliveredMail([{ messageId: between }, { messageId: 'mock.m_swept' }])
    expect(read.messages.map((m) => m.body)).toEqual(['The draft is ready.'])
    expect(read.gone).toBe(1)
  })
})

describe('the OS notification for mail (#1630)', () => {
  it('a new mail the host names raises one notification and one alert, one that needs a reply as a question and never as an approval; any other change raises none', async () => {
    const platform = attached()
    // The approval switch is not mail's: off, a question still calls the person
    useStore.setState((s) => ({ appFocused: false, prefs: { ...s.prefs, notifyPolicy: { ...notifyPolicyOf(s.prefs), approval: false } } }))
    const at = { type: 'mail_changed', toPerson: true } as const
    useStore.getState().dispatchEvent({ ...at, arrived: { messageId: 'm1', from: worker, needsReply: true, preview: 'Which branch?' } })
    useStore.getState().dispatchEvent({ ...at, arrived: { messageId: 'm2', from: { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }, needsReply: false, preview: 'Done.' } })
    // A read mark, a Done, the person's own mail: no `arrived`
    useStore.getState().dispatchEvent(at)
    await vi.waitFor(() => expect(platform.alerts).toHaveLength(2))
    expect(platform.notifications).toEqual([
      { title: 'Question from Parser', body: 'Which branch?' },
      { title: 'Mail from Centralu', body: 'Done.' },
    ])
    expect(platform.alerts.map((a) => a.kind)).toEqual(['done', 'done'])
  })
})
