import { describe, expect, it } from 'vitest'
import { closingFiles, MailItem, withAttachmentPaths, withMailFiles } from './entities/mail.js'
import { RpcMethods } from './commands.js'
import { HubMethods } from './machines-hub.js'

describe("a hub's offer (#2268)", () => {
  it("an offer's answer names the machine's id in mail with no more room than any other id", () => {
    const answer = RpcMethods['host.hubOffer'].result
    expect(answer.parse({ ok: true, mail: true, host: 'hub-bbbb2222' })).toMatchObject({ host: 'hub-bbbb2222' })
    expect(answer.safeParse({ ok: true, host: 'x'.repeat(201) }).success).toBe(false)
    expect(answer.parse({ ok: true, mail: true })).not.toHaveProperty('host')
  })
})

describe('mail kinds between linked machines (#2689)', () => {
  const offer = { hub: { id: 'hub-0000000a', name: 'Hub mac', label: 'hub-mac' }, mail: true, you: 'm1' }
  const sent = { sessionId: 's1', to: 'h1', text: 'main' }
  const ok = { ok: true, messageId: 'm1', to: 'h1', address: 'session:h/h1' }

  it('reads `mailKinds`, `ends` and `ended` when a peer sends them, and an older peer that sends none', () => {
    expect(HubMethods['hub.mail'].params.parse({ ...sent, ends: false }).ends).toBe(false)
    expect(RpcMethods['host.mail'].params.parse({ ...sent, from: 'session:h/h1', ends: true }).ends).toBe(true)
    expect(HubMethods['hub.mail'].result.parse({ ...ok, ended: false })).toMatchObject({ ended: false })
    expect(RpcMethods['host.mail'].result.parse({ ...ok, ended: true })).toMatchObject({ ended: true })
    expect(RpcMethods['host.hubOffer'].params.parse({ ...offer, mailKinds: true }).mailKinds).toBe(true)
    expect(RpcMethods['host.hubOffer'].result.parse({ ok: true, mail: true, mailKinds: true })).toMatchObject({ mailKinds: true })
    expect(HubMethods['hub.mail'].params.parse(sent)).not.toHaveProperty('ends')
    expect(HubMethods['hub.mail'].result.parse(ok)).not.toHaveProperty('ended')
    expect(RpcMethods['host.hubOffer'].params.parse(offer)).not.toHaveProperty('mailKinds')
    expect(RpcMethods['host.hubOffer'].result.parse({ ok: true, mail: true })).not.toHaveProperty('mailKinds')
  })
})

const party = { address: 'session:h/s1', kind: 'session' }
const message = (over: Record<string, unknown>) => ({ id: 'm1', sender: party, to: party, body: 'Which?', createdAt: 1, rootId: 'm1', ...over })

describe('a mail’s kind (#2985)', () => {
  it('reads ask, answer and note, and a mail from an older host or a kind this build does not know as one without a kind', () => {
    for (const kind of ['ask', 'answer', 'note']) expect(MailItem.parse(message({ kind })).kind).toBe(kind)
    expect(MailItem.parse(message({})).kind).toBeUndefined()
    expect(MailItem.parse(message({ kind: 'task' }))).toMatchObject({ id: 'm1', body: 'Which?', kind: undefined })
  })

  it('reads a peek at a mail as that mail, and refuses a peek with no mail', () => {
    expect(RpcMethods['mail.peek'].params.parse({ id: 'hub-aaaaaaaa.m_1' })).toEqual({ id: 'hub-aaaaaaaa.m_1' })
    expect(RpcMethods['mail.peek'].result.parse({ mail: message({ kind: 'note' }) }).mail).toMatchObject({ id: 'm1', kind: 'note', unread: false })
    expect(RpcMethods['mail.peek'].result.safeParse({}).success).toBe(false)
  })
})

describe('the first line of a mail’s chain (#3043)', () => {
  it('golden: the Inbox’s answer carries it on each mail, and a host from before it sends none', () => {
    const inbox = (mail: Record<string, unknown>) => RpcMethods['mail.inbox'].result.parse({ waiting: [], feed: [mail], older: false }).feed[0]
    const answer = message({ id: 'm2', body: 'main', replyTo: 'm1', rootId: 'm1', chainSize: 2 })
    expect(inbox({ ...answer, chainFirst: 'Which branch?' })).toMatchObject({ id: 'm2', body: 'main', chainSize: 2, chainFirst: 'Which branch?' })
    expect(inbox(answer)).toMatchObject({ id: 'm2', body: 'main', chainSize: 2 })
    expect(inbox(answer)).not.toHaveProperty('chainFirst')
  })
})

describe('a mail’s choices (#1630)', () => {
  it('reads as many strings as the sender gave, with no cap, and shows the mail without them when a shape this build cannot read comes, keeping the rest', () => {
    expect(MailItem.parse(message({ choices: ['main', 'dev'] })).choices).toEqual(['main', 'dev'])
    expect(MailItem.parse(message({ choices: ['1', '2', '3', '4', '5', '6', '7'] })).choices).toHaveLength(7)
    expect(MailItem.parse(message({ choices: ['only'] })).choices).toEqual(['only'])
    for (const choices of [[], 'main', [1, 2], { a: 1 }]) {
      const read = MailItem.parse(message({ choices }))
      expect(read.choices).toBeUndefined()
      expect(read).toMatchObject({ id: 'm1', body: 'Which?' })
    }
  })
})

const saved = (name: string) => ({ path: `/data/attachments/s1/${name}` })
const WINDOWS = { path: 'C:\\Users\\Jo Doe\\.centralu\\attachments\\s1\\1-a.png' }

describe('the files a message names in its closing lines', () => {
  it('are found as they were written, after words or alone, on either kind of path', () => {
    for (const text of ['Look at these', 'two\n\nparagraphs', ''])
      for (const attachments of [[saved('1-a.png')], [WINDOWS, saved('2-b.pdf')]])
        for (const body of [withAttachmentPaths(text, attachments), withAttachmentPaths(text, attachments).trim()]) expect(closingFiles({ body })).toEqual({ text, attachments, secrets: [] })
  })

  it('are only the last lines that name a saved file: words that begin with @, and a file named before more words, stay words', () => {
    for (const text of ['thanks\n@alice', 'see\n@src/app.ts', '@bob read docs/attachments/old/readme first', '@src/attachments/icons/logo.png', '@alice see https://x.com/attachments/12/a.png', `@${saved('1-a.png').path}\nis the one`, 'plain']) {
      expect(closingFiles({ body: text })).toEqual({ text, attachments: [], secrets: [] })
      expect(closingFiles({ body: `${text}\n@${saved('2-b.png').path}` })).toEqual({ text, attachments: [saved('2-b.png')], secrets: [] })
    }
  })

  it('are none in a picked choice, whose words are the asker’s', () => {
    const body = `@${saved('1-a.png').path}`
    expect(closingFiles({ body, choice: { n: 1, text: body } })).toEqual({ text: body, attachments: [], secrets: [] })
    expect(closingFiles({ body, choice: { n: 0, text: '' } })).toEqual({ text: '', attachments: [saved('1-a.png')], secrets: [] })
  })
})

describe('the secrets a reply names in its closing lines (#3014)', () => {
  const hex = '0123456789abcdef'.repeat(2)
  const posix = `/home/jo doe/.centralu/secrets/${hex}`
  const windows = `C:\\Users\\Jo Doe\\.centralu\\secrets\\${hex}`

  it('are found with their names as given, before the files, after words or alone', () => {
    for (const name of ['NPM_TOKEN', 'the "old" one', 'a\\b: c', '비밀 🔑', '": /secrets/'])
      for (const path of [posix, windows])
        for (const text of ['Use this', ''])
          for (const attachments of [[], [saved('1-a.png')]]) {
            const files = { attachments, secrets: [{ name, path }, { name: 'second', path: posix }] }
            for (const body of [withMailFiles(text, files), withMailFiles(text, files).trim()]) expect(closingFiles({ body })).toEqual({ text, ...files })
          }
  })

  it('are none in words that look like one, and none in a picked choice', () => {
    for (const text of [`Secret NPM: ${posix}`, `Secret "NPM": ${posix}x`, `Secret "NPM": secrets/${hex}`, `Secret "": ${posix}`, `Secret "\\x": ${posix}`, `Secret "NPM": ${posix}\nis the one`])
      expect(closingFiles({ body: text })).toEqual({ text, attachments: [], secrets: [] })
    const body = `Secret "NPM": ${posix}`
    expect(closingFiles({ body, choice: { n: 1, text: body } })).toEqual({ text: body, attachments: [], secrets: [] })
  })

  it('a message without files is its words alone', () => {
    expect(withMailFiles('words', { attachments: [], secrets: [] })).toBe('words')
  })
})
