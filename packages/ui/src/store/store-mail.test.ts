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
import { replyMode } from '../features/inbox/replyMode.js'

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

  it('shows the mail asked last: a read that comes back after a later ask, or after closing, shows nothing (#2728)', async () => {
    const platform = attached()
    const a = platform.seedMail({ from: worker, body: 'First' })
    const b = platform.seedMail({ from: worker, body: 'Second' })
    // Each read waits for the test to let it go, in the order the test picks
    const held = new Map<string, () => void>()
    const read = platform.mail.read.bind(platform.mail)
    vi.spyOn(platform.mail, 'read').mockImplementation((id) => new Promise((resolve) => held.set(id, () => resolve(read(id)))))
    const first = useStore.getState().openMail(a)
    const second = useStore.getState().openMail(b)
    held.get(b)!()
    await second
    held.get(a)!()
    await first
    expect(useStore.getState().mailOpen?.mail.id).toBe(b)

    const third = useStore.getState().openMail(a)
    useStore.getState().closeMail()
    held.get(a)!()
    await third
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

  it('Done takes the mail off the list before the host answers, and a refusal puts it back where it stood (#2786)', async () => {
    const platform = attached()
    const first = platform.seedMail({ from: worker, body: 'One?' })
    const second = platform.seedMail({ from: worker, body: 'Two?' })
    await useStore.getState().loadMail()
    await vi.waitFor(() => expect(useStore.getState().mail?.waiting.map((m) => m.id)).toEqual([second, first]))
    let refuse: (e: Error) => void = () => {}
    platform.mail.done = () => new Promise((_, no) => (refuse = no))

    await useStore.getState().openMail(second)
    const doing = useStore.getState().doneMail(second)
    expect(useStore.getState().mail?.waiting.map((m) => m.id)).toEqual([first])
    expect(useStore.getState().mail?.feed.find((m) => m.id === second)?.needsReply).toBe(false)
    expect(useStore.getState().mailOpen?.mail.needsReply).toBe(false)
    refuse(new Error('link down'))
    expect(await doing).toBe(false)

    expect(useStore.getState().mail?.waiting.map((m) => m.id)).toEqual([second, first])
    expect(useStore.getState().mail?.feed.find((m) => m.id === second)?.needsReply).toBe(true)
    expect(useStore.getState().mailOpen?.mail.needsReply).toBe(true)
  })

  it('says what failed when a mail cannot be opened', async () => {
    attached()
    await useStore.getState().openMail('mock.m_gone')
    expect(useStore.getState().mailOpen).toBeNull()
    expect(useStore.getState().toast).toBe('Could not open this mail: There is no mail mock.m_gone.')
  })

  it('a read that fails after a later ask says nothing: only the mail still asked for reports its failure (#2728)', async () => {
    const platform = attached()
    const b = platform.seedMail({ from: worker, body: 'Second' })
    const read = platform.mail.read.bind(platform.mail)
    let fail: (e: Error) => void = () => {}
    vi.spyOn(platform.mail, 'read').mockImplementation((id) => (id === b ? read(id) : new Promise((_, reject) => (fail = reject))))
    const first = useStore.getState().openMail('mock.m_left')
    await useStore.getState().openMail(b)
    fail(new Error('link down'))
    await first
    expect(useStore.getState().toast).toBeNull()
    expect(useStore.getState().mailOpen?.mail.id).toBe(b)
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

describe('a reply written in a mail’s reply box (ReplyBox)', () => {
  it('is kept per mail apart from the sessions’ drafts, through the Inbox closing and opening, and an empty one is dropped', () => {
    const st = () => useStore.getState()
    st().setReplyDraft('m1', { text: 'Half a reply', attachments: [] })
    st().setDraft('s1', { text: 'A turn', attachments: [] })
    st().toggleInbox(true)
    st().toggleInbox(false)
    st().toggleInbox(true)
    expect(st().replyDrafts).toEqual({ m1: { text: 'Half a reply', attachments: [] } })
    expect(st().drafts).toEqual({ s1: { text: 'A turn', attachments: [] } })
    st().setReplyDraft('m1', { text: '', attachments: [] })
    expect(st().replyDrafts).toEqual({})
  })

  it('is never written into the workspace snapshot', async () => {
    const platform = new MockPlatform()
    await useStore.getState().attach(platform)
    useStore.getState().setReplyDraft('m1', { text: 'Half a reply', attachments: [] })
    useStore.getState().setShowIgnored(false)
    await vi.waitFor(() => expect(platform.workspaceSnapshot).toMatchObject({ showIgnored: false }))
    expect(JSON.stringify(platform.workspaceSnapshot)).not.toContain('Half a reply')
  })

  it('sends as the person’s answer to the mail, never as a turn of the session; words on mail with choices pick none (design §5.2)', async () => {
    const platform = attached()
    const answer = vi.spyOn(platform.mail, 'answer')
    const send = vi.spyOn(platform.agents, 'send')
    const asked = platform.seedMail({ from: worker, body: 'main or release?', choices: ['main', 'release'] })
    const plain = platform.seedMail({ from: worker, body: 'Anything else?' })
    const of = (id: string) => ({ id, choices: id === asked ? ['main', 'release'] : undefined })
    expect(await replyMode(of(asked), useStore.getState().answerMail).send('neither: a hotfix branch')).toBe(true)
    expect(await replyMode(of(plain), useStore.getState().answerMail).send('No')).toBe(true)
    expect(answer.mock.calls).toEqual([
      [asked, 'neither: a hotfix branch', 0],
      [plain, 'No', undefined],
    ])
    expect(send).not.toHaveBeenCalled()
  })
})
