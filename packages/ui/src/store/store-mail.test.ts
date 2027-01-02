import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockPlatform, mockSessionParty } from '@cc/platform/mock'
import { notifyPolicyOf, type MachineInfo, type MailItem } from '@cc/protocol/client'
import { useStore, type ChatItem, type DraftSecret } from './store.js'
import { foldFacts } from './mailPeeks.js'
import { replyPlace, withUnsentReply } from './patch.js'
import { inboxCounts } from './inbox.js'
import { forgetSessions } from './sessionList.js'
import { keepDraftsIn } from './tabDrafts.js'
import { resetStore } from './store.test-helpers.js'
import { giveReply } from '../features/session/useReply.js'

beforeEach(resetStore)

const worker = mockSessionParty('s1', 'Parser')
const person = { address: 'person', kind: 'person', sessionId: null, name: null, state: null } as const
const item = (id: string): MailItem =>
  ({ id, sender: worker, to: person, body: 'Which?', replyTo: null, choice: null, createdAt: 0, unread: true, needsReply: true, answered: false, rootId: id, chainSize: 1 })

const BOX: MachineInfo = {
  id: 'box', name: 'Box', sshTarget: 'me@box', shell: 'posix', wslDistro: null, command: null, status: 'unreachable',
  error: null, versions: null, lastConnectedAt: null, nextAttemptAt: null, localPort: null, sameLocalPort: false, hostStarted: null, install: null, operation: null, autostart: null, elevated: null, logon: null, handover: null, autoReconnect: true, otherCredentials: null, otherCredentialsMore: 0, ownCredentialGone: false, credentialFileUnreadable: false, reach: { reachable: false },
}

function attached() {
  const platform = new MockPlatform()
  useStore.setState({ platform })
  platform.events.subscribe((e) => useStore.getState().dispatchEvent(e))
  return platform
}

describe('the list', () => {
  it('is read, kept current by the host’s news, and counts the mail that waits on the person’s reply, read or not', async () => {
    const platform = attached()
    await useStore.getState().loadMail()
    expect(useStore.getState().mail).toEqual({ waiting: [], feed: [], older: false })
    expect(inboxCounts(useStore.getState()).total).toBe(0)

    const note = platform.seedMail({ from: worker, body: 'Fixed it.', needsReply: false })
    const asked = platform.seedMail({ from: worker, body: 'main or release?' })
    await vi.waitFor(() => expect(useStore.getState().mail?.feed.map((m) => m.id)).toEqual([asked, note]))
    expect(inboxCounts(useStore.getState()).total).toBe(1)

    await useStore.getState().openMail(item(asked))
    await vi.waitFor(() => expect(useStore.getState().mail?.waiting[0]?.unread).toBe(false))
    expect(inboxCounts(useStore.getState()).total).toBe(1)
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
    platform.mail.inbox = async (page) => {
      reads++
      if (reads === 1) await held
      return real(page)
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

describe('a mail between agents (#3164)', () => {
  const lexer = mockSessionParty('s2', 'Lexer')

  async function threePages() {
    const platform = attached()
    const ids = Array.from({ length: 120 }, (_, i) => platform.seedMail({ from: worker, body: `m${i}`, needsReply: false })).reverse()
    await useStore.getState().loadMail()
    for (let i = 0; i < 2; i++) await useStore.getState().loadOlderMail()
    expect(useStore.getState().mail?.feed.map((m) => m.id)).toEqual(ids)
    const { inbox, read } = platform.mail
    const asked: (string | undefined)[] = []
    platform.mail.inbox = async (page) => {
      asked.push(page?.before)
      return inbox(page)
    }
    const opened: string[] = []
    platform.mail.read = async (m) => {
      opened.push(m.id)
      return read(m)
    }
    const between = (replyTo?: string) => platform.seedMail({ from: worker, to: lexer, body: 'Which port?', needsReply: false, ...(replyTo ? { replyTo } : {}) })
    const settled = () => vi.waitFor(async () => {
      const seen = asked.length
      await new Promise((r) => setImmediate(r))
      expect(asked).toHaveLength(seen)
    })
    const sizeOf = (id: string) => useStore.getState().mail?.feed.find((m) => m.id === id)?.chainSize
    return { platform, ids, asked, opened, between, settled, sizeOf }
  }

  it('reads nothing again when no mail shown is of its chain', async () => {
    const { ids, asked, opened, between, settled } = await threePages()
    await useStore.getState().openMail(item(ids[0]!))
    await settled()
    asked.length = opened.length = 0
    const before = useStore.getState().mail
    between(between())
    await settled()
    expect({ asked, opened }).toEqual({ asked: [], opened: [] })
    expect(useStore.getState().mail).toBe(before)
  })

  it.each([0, 119])('reads every page shown again when row %i is of its chain', async (at) => {
    const { ids, asked, between, sizeOf } = await threePages()
    between(ids[at])
    await vi.waitFor(() => expect(sizeOf(ids[at]!)).toBe(2))
    expect(asked).toHaveLength(3)
    expect(useStore.getState().mail!.feed.map((m) => m.id)).toEqual(ids)
  })

  it('is read into the opened mail when only that is of its chain', async () => {
    const { opened, between, settled } = await threePages()
    const port = between()
    await useStore.getState().openMail(item(port))
    await settled()
    opened.length = 0
    between()
    await settled()
    expect(opened).toEqual([])
    between(port)
    await vi.waitFor(() => expect(useStore.getState().mailOpen?.chain).toHaveLength(2))
  })

  it('makes up for a read of the list, or of the opened mail, that failed, whatever its chain', async () => {
    const { platform, ids, between, settled, sizeOf } = await threePages()
    await useStore.getState().openMail(item(ids[60]!))
    await settled()
    const failsOnce = (what: 'inbox' | 'read', error: Error) => {
      const real = platform.mail[what]
      const failing = vi.fn(async () => {
        Object.assign(platform.mail, { [what]: real })
        throw error
      })
      Object.assign(platform.mail, { [what]: failing })
      return failing
    }
    const linkDown = new Error('link down')
    const hostFailed = Object.assign(new Error('database is locked'), { code: 'internal' })
    for (const [what, error, size] of [['inbox', linkDown, 2], ['read', linkDown, 3], ['read', hostFailed, 4]] as const) {
      const failing = failsOnce(what, error)
      between(ids[60])
      await vi.waitFor(() => expect(failing).toHaveBeenCalled())
      await settled()
      between()
      await vi.waitFor(() => expect([sizeOf(ids[60]!), useStore.getState().mailOpen?.chain.length]).toEqual([size, size]))
    }
  })

  it('makes up for an opened mail that could not be read while the list was, whatever its chain', async () => {
    const { platform, ids, between, settled } = await threePages()
    const { inbox, read } = platform.mail
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    platform.mail.inbox = async (page) => {
      await held
      return inbox(page)
    }
    const list = useStore.getState().loadMail()
    platform.mail.read = async () => {
      throw Object.assign(new Error('database is locked'), { code: 'internal' })
    }
    await useStore.getState().openMail(item(ids[60]!))
    platform.mail.read = read
    release()
    await list
    await settled()
    expect(useStore.getState().mailOpen).toMatchObject({ mail: { id: ids[60] }, chain: [{ id: ids[60] }] })
    between()
    await vi.waitFor(() => expect(useStore.getState().mailOpen?.chain).toHaveLength(1))
  })

  it('that comes while the first read is under way is not lost', async () => {
    const { platform, ids, between, sizeOf } = await threePages()
    useStore.setState({ mail: null })
    const inbox = platform.mail.inbox
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    platform.mail.inbox = async (page) => {
      platform.mail.inbox = inbox
      const read = await inbox(page)
      await held
      return read
    }
    const first = useStore.getState().loadMail()
    await vi.waitFor(() => expect(platform.mail.inbox).toBe(inbox))
    between(ids[0])
    release()
    await first
    expect(sizeOf(ids[0]!)).toBe(2)
  })

  it('that no news told of is in the opened mail after the read a reconnect makes', async () => {
    const { platform, ids, between, settled } = await threePages()
    await useStore.getState().openMail(item(ids[0]!))
    await settled()
    useStore.setState({ platform: null })
    between(ids[0])
    await settled()
    expect(useStore.getState().mailOpen?.chain).toHaveLength(1)
    useStore.setState({ platform })
    await useStore.getState().loadMail()
    expect(useStore.getState().mailOpen?.chain).toHaveLength(2)
  })

  it('reads nothing again after the host refused the opened mail, which it no longer has', async () => {
    const { platform, ids, asked, between, settled } = await threePages()
    await useStore.getState().openMail(item(ids[60]!))
    await settled()
    platform.mail.read = async () => {
      throw Object.assign(new Error('no longer kept'), { code: 'refused' })
    }
    await useStore.getState().loadMail()
    asked.length = 0
    between()
    await settled()
    expect(asked).toEqual([])
  })

  it('from a host that names no chain reads every page shown again', async () => {
    const { asked } = await threePages()
    useStore.getState().dispatchEvent({ type: 'mail_changed', toPerson: false })
    await vi.waitFor(() => expect(asked).toHaveLength(3))
  })
})

describe('a mail in the Inbox', () => {
  it('opens with its chain, takes the person’s reply, and is read again with it', async () => {
    const platform = attached()
    const first = platform.seedMail({ from: worker, body: 'Fixed it.', needsReply: false })
    const asked = platform.seedMail({ from: worker, body: 'Merge it?', replyTo: first })
    await useStore.getState().openMail(item(asked))
    expect(useStore.getState().mailOpen).toMatchObject({ mail: { id: asked, unread: false }, chain: [{ id: first }, { id: asked }] })
    expect(await useStore.getState().answerMail(asked, 'yes')).toBe(true)
    await vi.waitFor(() => expect(useStore.getState().mailOpen).toMatchObject({ mail: { needsReply: false, answered: true }, chain: [{ id: first }, { id: asked }, { body: 'yes', sender: { kind: 'person' } }] }))
    await vi.waitFor(() => expect(inboxCounts(useStore.getState()).total).toBe(0))
    useStore.getState().closeMail()
    expect(useStore.getState().mailOpen).toBeNull()
  })

  it('shows the mail asked last: a read that comes back after a later ask, or after closing, shows nothing (#2728)', async () => {
    const platform = attached()
    const a = platform.seedMail({ from: worker, body: 'First' })
    const b = platform.seedMail({ from: worker, body: 'Second' })
    const held = new Map<string, () => void>()
    const read = platform.mail.read.bind(platform.mail)
    vi.spyOn(platform.mail, 'read').mockImplementation(({ id }) => new Promise((resolve) => held.set(id, () => resolve(read({ id })))))
    const first = useStore.getState().openMail(item(a))
    const second = useStore.getState().openMail(item(b))
    held.get(b)!()
    await second
    held.get(a)!()
    await first
    expect(useStore.getState().mailOpen?.mail.id).toBe(b)

    const third = useStore.getState().openMail(item(a))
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
    expect(spy).toHaveBeenCalledWith({ id: asked, text: 'dev', choice: 2 })
  })

  it('a mail is settled here by this window’s Done or pick, not by words and not by one that failed (#3094)', async () => {
    const platform = attached()
    const seen = () => useStore.getState().settledHere?.id ?? null
    const [worded, picked, done] = ['a', 'b', 'c'].map((body) => platform.seedMail({ from: worker, body, choices: ['main', 'dev'] }))
    await useStore.getState().answerMail(worded!, 'neither', 0)
    await useStore.getState().doneMail('mock.m_gone')
    expect(seen()).toBeNull()
    await useStore.getState().answerMail(picked!, 'dev', 2)
    expect(seen()).toBe(picked)
    await useStore.getState().doneMail(done!)
    expect(seen()).toBe(done)
  })

  it('Done takes it off the list without a reply, and the host’s refusal is toasted in its own words', async () => {
    const platform = attached()
    const asked = platform.seedMail({ from: worker, body: 'Merge it?' })
    await useStore.getState().loadMail()
    expect(await useStore.getState().doneMail(asked)).toBe(true)
    await vi.waitFor(() => expect(useStore.getState().mail?.waiting).toEqual([]))
    expect(await useStore.getState().doneMail('mock.m_gone')).toBe(false)
    expect(useStore.getState().toast).toBe('There is no mail mock.m_gone.')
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

    await useStore.getState().openMail(item(second))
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

  it('shows the mail asked for at once, before its read answers, and the read fills in its chain (#2886)', async () => {
    const platform = attached()
    const first = platform.seedMail({ from: worker, body: 'Fixed it.', needsReply: false })
    const asked = platform.seedMail({ from: worker, body: 'Merge it?', replyTo: first })
    let answer: () => void = () => {}
    const read = platform.mail.read.bind(platform.mail)
    vi.spyOn(platform.mail, 'read').mockImplementation(({ id }) => new Promise((resolve) => (answer = () => resolve(read({ id })))))
    const opening = useStore.getState().openMail(item(asked))
    expect(useStore.getState().mailOpen).toEqual({ mail: item(asked), chain: [item(asked)] })
    answer()
    await opening
    expect(useStore.getState().mailOpen).toMatchObject({ mail: { id: asked, body: 'Merge it?' }, chain: [{ id: first }, { id: asked }] })
  })

  it('a read that fails keeps the mail it put up, and opening the mail shown keeps what its read brought (#2886)', async () => {
    const platform = attached()
    const first = platform.seedMail({ from: worker, body: 'Fixed it.', needsReply: false })
    const asked = platform.seedMail({ from: worker, body: 'Merge it?', replyTo: first })
    await useStore.getState().openMail(item(asked))
    const loaded = useStore.getState().mailOpen
    expect(loaded).toMatchObject({ chain: [{ id: first }, { id: asked }] })
    vi.spyOn(platform.mail, 'read').mockRejectedValue(new Error('link down'))
    await useStore.getState().openMail(item(asked))
    expect(useStore.getState().mailOpen).toBe(loaded)
    expect(useStore.getState().toast).toBe('Could not open this mail: link down')
  })

  it('says what failed when a mail cannot be opened', async () => {
    attached()
    await useStore.getState().openMail(item('mock.m_gone'))
    expect(useStore.getState().mailOpen).toEqual({ mail: item('mock.m_gone'), chain: [item('mock.m_gone')] })
    expect(useStore.getState().toast).toBe('Could not open this mail: There is no mail mock.m_gone.')
  })

  it('a read that fails after a later ask says nothing: only the mail still asked for reports its failure (#2728)', async () => {
    const platform = attached()
    const b = platform.seedMail({ from: worker, body: 'Second' })
    const read = platform.mail.read.bind(platform.mail)
    let fail: (e: Error) => void = () => {}
    vi.spyOn(platform.mail, 'read').mockImplementation(({ id }) => (id === b ? read({ id }) : new Promise((_, reject) => (fail = reject))))
    const first = useStore.getState().openMail(item('mock.m_left'))
    await useStore.getState().openMail(item(b))
    fail(new Error('link down'))
    await first
    expect(useStore.getState().toast).toBeNull()
    expect(useStore.getState().mailOpen?.mail.id).toBe(b)
  })
})

describe("the window's copy of the mails a conversation names (#2985)", () => {
  const machine = (status: MachineInfo['status']) => ({ type: 'machine_status', machine: { ...BOX, status, reach: { reachable: status === 'connected' } } }) as const
  const peekWith = (platform: MockPlatform, fail: (id: string) => Error | null) => {
    const peek = platform.mail.peek.bind(platform.mail)
    const asked: string[] = []
    platform.mail.peek = ({ id }) => {
      asked.push(id)
      const e = fail(id)
      return e ? Promise.reject(e) : peek({ id })
    }
    return asked
  }
  const peeks = () => useStore.getState().mailPeeks

  it('reads each mail once by id without marking it read, and keeps a mail no longer kept as gone, never asked again', async () => {
    const platform = attached()
    const mine = platform.seedMail({ from: worker, body: 'Which branch?' })
    const asked = peekWith(platform, () => null)
    await useStore.getState().peekMail([mine, 'mock.m_swept', mine])
    await useStore.getState().peekMail([mine, 'mock.m_swept'])
    expect(asked).toEqual([mine, 'mock.m_swept'])
    expect(peeks()[mine]).toMatchObject({ state: 'read', mail: { body: 'Which branch?', unread: true } })
    expect(peeks()['mock.m_swept']).toEqual({ state: 'gone' })
    useStore.getState().dispatchEvent(machine('unreachable'))
    useStore.getState().dispatchEvent(machine('connected'))
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    expect(peeks()['mock.m_swept']).toEqual({ state: 'gone' })
  })

  it.each([
    ['a link that drops during the read', () => Object.assign(new Error('Connection lost before an answer came'), { code: 'connection_lost' })],
    ['a linked host without mail.peek', () => Object.assign(new Error('Unknown method: mail.peek.'), { code: 'internal' })],
  ])('%s leaves the mail unread until the link is back, then reads it once', async (_case, error) => {
    const platform = attached()
    const id = platform.seedMail({ from: worker, body: 'Which branch?' })
    let down = true
    const asked = peekWith(platform, () => (down ? error() : null))
    useStore.getState().dispatchEvent(machine('unreachable'))
    await useStore.getState().peekMail([id])
    await useStore.getState().peekMail([id])
    expect(asked).toEqual([id])
    expect(peeks()[id]).toMatchObject({ state: 'failed' })
    down = false
    useStore.getState().dispatchEvent(machine('connected'))
    await vi.waitFor(() => expect(peeks()[id]).toMatchObject({ state: 'read', mail: { body: 'Which branch?' } }))
    useStore.getState().dispatchEvent(machine('connected'))
    expect(asked).toEqual([id, id])
  })

  it('keeps the reason of a mail that could not be read while it is read again, so its row stays where it stands (#3099)', async () => {
    const platform = attached()
    const id = platform.seedMail({ from: worker, body: 'Which branch?' })
    let down = true
    peekWith(platform, () => (down ? new Error('link down') : null))
    await useStore.getState().peekMail([id])
    down = false
    const again = useStore.getState().peekMail([id], true)
    expect(peeks()[id]).toEqual({ state: 'failed', reason: 'link down' })
    await again
    expect(peeks()[id]).toMatchObject({ state: 'read' })
  })

  it("a mail the Inbox holds is the person's also while it cannot be read, and one read stays so when the host lets it go (#3099)", async () => {
    const platform = attached()
    const [id, other] = ['Which branch?', 'Which day?'].map((body) => platform.seedMail({ from: worker, body })) as [string, string]
    let error: Error | null = new Error('link down')
    useStore.setState({ chat: { s1: [{ kind: 'mark', seq: 1, text: '', notice: { delivered: [{ messageId: id }, { messageId: other }] } } as unknown as ChatItem] } })
    peekWith(platform, (asked) => (asked === other ? null : error))
    const withPerson = (mail: string) => foldFacts(undefined, peeks(), useStore.getState().mail).withPerson(mail)
    await useStore.getState().peekMail([id, other, 'mock.m_other'])
    await useStore.getState().loadMail()
    expect([withPerson(id), withPerson('mock.m_other')]).toEqual([true, false])
    error = null
    await useStore.getState().peekMail([id], true)
    error = Object.assign(new Error('no longer kept'), { code: 'refused' })
    platform.mail.inbox = async () => ({ waiting: [], feed: [], older: false })
    await platform.mail.answer({ id: other, text: 'Monday' })
    await vi.waitFor(() => expect(peeks()[other]).toMatchObject({ state: 'read', mail: { needsReply: false } }))
    expect(withPerson(id)).toBe(true)
  })

  it('reads a question to the person again once it no longer waits, and not while it does', async () => {
    const platform = attached()
    const id = platform.seedMail({ from: worker, body: 'Which branch?', choices: ['main', 'dev'] })
    const asked = peekWith(platform, () => null)
    await useStore.getState().peekMail([id])
    await useStore.getState().loadMail()
    expect(asked).toEqual([id])
    await platform.mail.answer({ id, text: 'dev', choice: 2 })
    await vi.waitFor(() => expect(peeks()[id]).toMatchObject({ state: 'read', mail: { needsReply: false, answered: true } }))
    const settled = asked.length
    await useStore.getState().loadMail()
    expect(asked).toHaveLength(settled)
  })

  it('lets a peek go once no conversation held here has its mail, keeps the one being answered and the question of an answer shown, and reads it again when its row is back', async () => {
    const platform = attached()
    const [shown, answering, left, next] = ['A?', 'B?', 'C?', 'D?'].map((body) => platform.seedMail({ from: worker, body }))
    const question = platform.seedMail({ from: worker, body: 'E?' })
    const answer = platform.seedMail({ from: worker, body: 'E.', replyTo: question })
    const asked = peekWith(platform, () => null)
    const rowOf = (messageId: string) => ({ kind: 'mark' as const, seq: 1, text: '', notice: { delivered: [{ messageId }] } }) as unknown as ChatItem
    useStore.setState({ chat: { s1: [rowOf(shown!), rowOf(answer)], s2: [rowOf(left!)] }, replyingTo: { s1: item(answering!) } })
    await useStore.getState().peekMail([shown!, answering!, left!, question, answer])
    useStore.setState((s) => ({ chat: { ...s.chat, s2: [] } }))
    await useStore.getState().peekMail([next!])
    expect(Object.keys(peeks()).sort()).toEqual([shown, answering, question, answer, next].sort())
    await useStore.getState().peekMail([left!])
    expect(asked.filter((id) => id === left)).toHaveLength(2)
    expect(peeks()[left!]).toMatchObject({ state: 'read', mail: { body: 'C?' } })
  })

  it("reads a mail again when the window's own connection is back", async () => {
    const platform = new MockPlatform()
    await useStore.getState().attach(platform)
    const id = platform.seedMail({ from: worker, body: 'Which branch?' })
    let down = true
    peekWith(platform, () => (down ? Object.assign(new Error('Connection closed'), { code: 'connection_closed' }) : null))
    platform.setConnectionState('disconnected')
    await useStore.getState().peekMail([id])
    expect(peeks()[id]).toMatchObject({ state: 'failed' })
    down = false
    platform.setConnectionState('connected')
    await vi.waitFor(() => expect(peeks()[id]).toMatchObject({ state: 'read' }))
  })
})

describe('the OS notification for mail (#1630)', () => {
  it('a new mail the host names raises one notification and one alert, one that needs a reply as a question and never as an approval; any other change raises none', async () => {
    const platform = attached()
    useStore.setState((s) => ({ appFocused: false, prefs: { ...s.prefs, notifyPolicy: { ...notifyPolicyOf(s.prefs), done: false } } }))
    const at = { type: 'mail_changed', toPerson: true } as const
    useStore.getState().dispatchEvent({ ...at, arrived: { messageId: 'm1', from: worker, needsReply: true, preview: 'Which branch?' } })
    useStore.getState().dispatchEvent({ ...at, arrived: { messageId: 'm2', from: { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }, needsReply: false, preview: 'Done.' } })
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
    st().setReplyDraft('m1', { text: 'Half a reply', attachments: [], secrets: [{ name: 'NPM_TOKEN', file: 'f', value: 'marker-value' }], entry: null, waited: true })
    st().setDraft('s1', { text: 'A turn', attachments: [] })
    st().toggleInbox(true)
    st().toggleInbox(false)
    st().toggleInbox(true)
    expect(st().replyDrafts).toEqual({ m1: { text: 'Half a reply', attachments: [], secrets: [{ name: 'NPM_TOKEN', file: 'f', value: 'marker-value' }], entry: null, waited: true } })
    expect(st().drafts).toEqual({ s1: { text: 'A turn', attachments: [] } })
    st().setReplyDraft('m1', { text: '', attachments: [], secrets: [], entry: null, waited: true })
    expect(st().replyDrafts).toEqual({})
  })

  const sessionHere = (id: string) => useStore.setState({ sessions: { [id]: { id, name: 'Parser' } as never } })

  it('in the conversation takes the box’s words along, after those of it that could not be sent, and gives them back as it closes; one written in the Inbox stays there (#3084, #3605)', () => {
    const st = () => useStore.getState()
    sessionHere('s1')
    const secrets = [{ name: 'NPM_TOKEN', file: 'f', value: 'marker-value' }]
    const inInbox = { text: 'release', attachments: [], secrets: [], entry: null, waited: true }
    const here = replyPlace(st(), 'm1', 's1')
    st().setReplyDraft('m1', inInbox)
    st().setReplyDraft(here, { ...inInbox, text: 'main', secrets })
    st().setDraft('s1', { text: 'and more', attachments: [] })
    for (let i = 0; i < 2; i++) st().replyTo('s1', item('m1'))
    expect(st().drafts).toEqual({})
    expect(st().replyDrafts).toEqual({ m1: inInbox, [here]: { ...inInbox, text: 'main\nand more', secrets } })
    st().endReply('s1')
    expect(st().drafts).toEqual({ s1: { text: 'main\nand more', attachments: [] } })
    expect(st().replyDrafts).toEqual({ m1: inInbox, [here]: { ...inInbox, text: '', secrets } })
  })

  it('moves with the box from one mail to the next, and leaves what the box does not show: a draft behind a called-up message, and words that came back meanwhile (#3605)', () => {
    const st = () => useStore.getState()
    sessionHere('s1')
    st().setDraft('s1', { text: 'my draft', attachments: [], called: { back: 1, text: 'older' } })
    st().replyTo('s1', item('m1'))
    expect(st().drafts).toEqual({ s1: { text: 'my draft', attachments: [] } })
    st().dispatchEvent({ type: 'notice', sessionId: 's1', level: 'warning', text: 'not delivered', undelivered: ['lost'] })
    st().replyTo('s1', item('m2'))
    expect(Object.values(st().replyDrafts).map((d) => d.text)).toEqual(['older'])
    st().endReply('s1')
    expect(st()).toMatchObject({ replyDrafts: {}, replyingTo: {}, drafts: { s1: { text: 'lost\nmy draft\nolder' } } })
  })

  it('goes with the words kept of a session that is gone, the open one and one that waits alike, and leaves nothing of it behind (#3605)', () => {
    const st = () => useStore.getState()
    sessionHere('s1')
    const inInbox = { text: 'release', attachments: [], secrets: [], entry: null, waited: true }
    st().setReplyDraft('m1', inInbox)
    st().setReplyDraft(replyPlace(st(), 'm1', 's1'), { ...inInbox, text: 'not sent' })
    st().setDraft('s1', { text: 'half a reply', attachments: [] })
    st().replyTo('s1', item('m2'))
    useStore.setState((s) => forgetSessions(s, new Set(['s1'])))
    expect(st().keptDrafts).toEqual([{ sessionId: 's1', name: 'Parser', text: 'not sent\nhalf a reply' }])
    expect(st().replyDrafts).toEqual({ m1: inInbox })
  })

  it('open in the conversation is back in the message box after the tab is loaded again (#3605)', () => {
    sessionHere('s1')
    const held = new Map<string, string>()
    const tab = { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) } as Storage
    keepDraftsIn(tab)()
    const stop = keepDraftsIn(tab)
    useStore.getState().setDraft('s1', { text: 'half a reply', attachments: [] })
    useStore.getState().replyTo('s1', item('m1'))
    useStore.getState().dispatchEvent({ type: 'notice', sessionId: 's1', level: 'warning', text: 'not delivered', undelivered: ['lost'] })
    stop()
    keepDraftsIn(tab)()
    expect(useStore.getState().drafts).toEqual({ s1: { text: 'lost\nhalf a reply', attachments: [] } })
  })

  it('is never written into the workspace snapshot', async () => {
    const platform = new MockPlatform()
    await useStore.getState().attach(platform)
    useStore.getState().setReplyDraft('m1', { text: 'Half a reply', attachments: [], secrets: [{ name: 'NPM_TOKEN', file: 'f', value: 'marker-value' }], entry: null, waited: true })
    useStore.getState().setShowIgnored(false)
    await vi.waitFor(() => expect(platform.workspaceSnapshot).toMatchObject({ showIgnored: false }))
    expect(JSON.stringify(platform.workspaceSnapshot)).not.toContain('Half a reply')
    expect(JSON.stringify(platform.workspaceSnapshot)).not.toMatch(/NPM_TOKEN|marker-value/)
  })

  it('sends as the person’s answer to the mail, never as a turn of the session; words on mail with choices pick none', async () => {
    const platform = attached()
    const answer = vi.spyOn(platform.mail, 'answer')
    const send = vi.spyOn(platform.agents, 'send')
    const asked = platform.seedMail({ from: worker, body: 'main or release?', choices: ['main', 'release'] })
    const plain = platform.seedMail({ from: worker, body: 'Anything else?' })
    const words = (text: string) => ({ text, attachments: [], secrets: [] })
    expect(await giveReply({ ...item(asked), choices: ['main', 'release'] }, words('neither: a hotfix branch'))).toBe(true)
    expect(await giveReply(item(plain), words('No'))).toBe(true)
    expect(answer.mock.calls).toEqual([
      [{ id: asked, text: 'neither: a hotfix branch', choice: 0 }],
      [{ id: plain, text: 'No', choice: undefined }],
    ])
    expect(send).not.toHaveBeenCalled()
  })
})

describe('the secrets of a reply, written before its mail (#3014)', () => {
  const MARKER = 'marker-value-3014'
  const secret = (name: string) => ({ name, file: `file-${name}`, value: `${MARKER} ${name}\r\n` })
  const save = (secrets: DraftSecret[]) => useStore.getState().saveSecrets('s1', secrets)

  it('go to their files one by one, unchanged, and are named by their place alone; a second Send writes them again in the same place', async () => {
    const platform = attached()
    const saved = await save([secret('A'), secret('B')])
    expect(platform.mockSecrets.savedSecrets).toEqual([{ sessionId: 's1', file: 'file-A', value: `${MARKER} A\r\n` }, { sessionId: 's1', file: 'file-B', value: `${MARKER} B\r\n` }])
    expect(saved?.map((s) => s.name)).toEqual(['A', 'B'])
    expect(JSON.stringify(saved)).not.toContain(MARKER)
    expect(await save([secret('A'), secret('B')])).toEqual(saved)
    expect(platform.mockSecrets.savedSecrets).toHaveLength(4)
  })

  it.each([
    ['refused', 'Box runs an older Centralu.', 'Box runs an older Centralu.'],
    ['connection_lost', `lost with ${MARKER}; the host may or may not have done this`, 'The secret could not be handed over. Nothing was sent. Send again.'],
    ['internal', 'The link dropped; it may or may not have done this', 'The secret could not be handed over. Nothing was sent. Send again.'],
  ])('one that does not arrive (%s) stops the reply, and the person reads that nothing was sent', async (code, message, says) => {
    const platform = attached()
    const write = platform.secrets.save
    vi.spyOn(platform.secrets, 'save').mockImplementationOnce(write).mockRejectedValueOnce(Object.assign(new Error(message), { code }))
    expect(await save([secret('A'), secret('B'), secret('C')])).toBeNull()
    expect(platform.mockSecrets.savedSecrets).toHaveLength(1)
    expect(useStore.getState().toast).toBe(says)
  })

  it('that did not go come back beside the ones added since; one entered again under the same name stays the new one', () => {
    const unsent = { text: 'Use it', attachments: [], secrets: [secret('A'), secret('B')] }
    const since = { text: 'and this', attachments: [], secrets: [{ name: 'B', file: 'file-newer', value: 'newer' }], entry: secret('C'), waited: true }
    expect(withUnsentReply(since, unsent)).toEqual({ text: 'Use it\nand this', attachments: [], secrets: [secret('A'), { name: 'B', file: 'file-newer', value: 'newer' }], entry: secret('C'), waited: true })
  })
})
