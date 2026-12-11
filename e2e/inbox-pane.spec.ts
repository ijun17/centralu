import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'

/**
 * The Inbox's pane beside the list (owner, 2026-12-10 and 2026-12-11, #2728): a row shows only what it waits on, drawn with the
 * conversation's own pieces, never a session's conversation. A session row: its approval card, its question card or its turn's
 * last answer, under the session's header with Open session. A mail row: the mail and its direct replies, read as the cursor
 * reaches it. A row with no session says where it opens. The mail's reply box takes words only and keeps a draft per mail.
 */

const YOU = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const party = (sid: string, name: string) => ({ address: `session:mock/${sid}`, kind: 'session', sessionId: sid, name, state: 'idle' })
const seed = (page: Page, spec: Record<string, unknown>) => page.evaluate((s) => (window as any).__mock.seedMail(s) as string, spec)
const right = (page: Page) => page.getByTestId('inbox-right')

/** Wide, so the pane stands beside the list */
async function wide(page: Page, projects: string[] = ['/tmp/alpha']): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 860 })
  await setup(page, { projects })
}

/** Nothing of a session's conversation or its composer is in the pane */
async function noConversation(page: Page): Promise<void> {
  for (const id of ['chat-stream', 'msg-user', 'prompt-input']) await expect(right(page).getByTestId(id)).toHaveCount(0)
}

test('an approval’s row shows its card alone under the session’s header, and Open session goes to the session', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Cleaner')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => (window as any).__mock.requestApproval(s, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' }, 'r1'), sid)
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Cleaner')
  await expect(right(page).getByTestId('approval-card')).toBeVisible()
  await noConversation(page)
  await right(page).getByTestId('pane-open-session').click()
  await expect(page.getByTestId('inbox')).toBeHidden()
  await expect(page.getByTestId('session-name')).toHaveText('Cleaner')
})

test('a question’s row shows its card alone', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Writer')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate(
    (s) =>
      (window as any).__mock.emit({
        type: 'question_request',
        sessionId: s,
        requestId: 'q1',
        questions: [{ question: 'Which line?', header: 'Hero', multiSelect: false, options: [{ label: 'One', description: '' }, { label: 'Two', description: '' }] }],
      }),
    sid,
  )
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('question-card')).toContainText('Which line?')
  await noConversation(page)
})

test('a finished turn’s row shows its last answer bubble only, and one that ended without words says so', async ({ page }) => {
  await wide(page)
  const said = await newSession(page, 'alpha', 'Said')
  const silent = await newSession(page, 'alpha', 'Silent')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate(
    ([a, b]) => {
      const m = (window as any).__mock
      m.emit({ type: 'message_delta', sessionId: a, role: 'assistant', text: 'An earlier answer.' })
      m.emit({ type: 'tool_call', sessionId: a, callId: 'c1', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
      m.emit({ type: 'tool_result', sessionId: a, callId: 'c1', ok: true, summary: 'read' })
      m.emit({ type: 'message_delta', sessionId: a, role: 'assistant', text: 'The last answer.' })
      m.emit({ type: 'turn_complete', sessionId: a })
      m.emit({ type: 'tool_call', sessionId: b, callId: 'c2', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
      m.emit({ type: 'tool_result', sessionId: b, callId: 'c2', ok: true, summary: 'read' })
      m.emit({ type: 'turn_complete', sessionId: b })
    },
    [said, silent],
  )
  await page.getByTestId('counter').click()
  await page.getByTestId(`inbox-item-${said}`).click({ position: { x: 40, y: 12 } })
  // The bubble after the tool call, not the one before it, nor the call
  await expect(right(page).getByTestId('last-answer')).toHaveText(/The last answer\./)
  await expect(right(page).getByTestId('last-answer')).not.toContainText('An earlier answer.')
  await noConversation(page)
  await page.getByTestId(`inbox-item-${silent}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer-none')).toContainText('No answer in words')
})

test('a row with no session says it opens on its own screen', async ({ page }) => {
  await wide(page)
  await page.evaluate(() => (window as any).__mock.saveProposal({ mcp: { name: 'github', command: 'npx', args: ['github-mcp'] } }))
  await page.getByTestId('counter').click()
  await expect(page.locator('[data-testid^="inbox-item-proposal:"]')).toHaveCount(1)
  await expect(right(page).getByTestId('inbox-pane-empty')).toContainText('Opens on its own screen')
})

test('the cursor on a mail reads it and shows its direct replies; moving on shows the next, with its own', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const lexer = party(sid, 'Lexer')
  const older = await seed(page, { from: lexer, body: 'Keep the old flag?' })
  await seed(page, { from: YOU, to: lexer, body: 'Why keep it?', needsReply: false, replyTo: older })
  const newer = await seed(page, { from: lexer, body: 'Merge now?' })
  const r1 = await seed(page, { from: YOU, to: lexer, body: 'Did WebKit pass?', needsReply: false, replyTo: newer })
  const r2 = await seed(page, { from: lexer, body: 'Yes, 212 passed.', needsReply: false, replyTo: newer })
  await page.getByTestId('counter').click()
  // The newest waiting mail is on top: shown with both its replies, in order, without a press
  await expect(right(page).getByTestId(`mail-bubble-${r1}`)).toContainText('Did WebKit pass?')
  await expect(right(page).getByTestId(`mail-bubble-${r2}`)).toContainText('Yes, 212 passed.')
  const y = async (id: string) => (await right(page).getByTestId(`mail-bubble-${id}`).boundingBox())!.y
  expect(await y(newer)).toBeLessThan(await y(r1))
  expect(await y(r1)).toBeLessThan(await y(r2))
  // Read, as the pane showed it
  await expect.poll(() => page.evaluate((id) => (window as any).__store.getState().mail.feed.find((m: { id: string }) => m.id === id)?.unread, newer)).toBe(false)
  await noConversation(page)
  await page.keyboard.press('j')
  await expect(right(page).getByTestId('mail-message')).toContainText('Keep the old flag?')
  await expect(right(page).getByTestId('mail-message')).toContainText('Why keep it?')
  await expect(right(page).getByTestId('mail-message')).not.toContainText('Merge now?')
})

test('what the pane shows fades in as the cursor moves, and takes a press at once', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  await seed(page, { from: party(sid, 'Lexer'), body: 'First?' })
  await seed(page, { from: party(sid, 'Lexer'), body: 'Second?' })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Second?')
  await page.keyboard.press('j')
  await expect(right(page).getByTestId('mail-message')).toContainText('First?')
  const fade = await right(page).getByTestId('mail-view').evaluate((el) => getComputedStyle(el.parentElement!).animationName)
  expect(fade).toBe('cc-fade')
  await right(page).getByTestId('mail-reply').click()
  await expect(right(page).getByTestId('mail-reply')).toBeFocused()
})

test('a reply box takes text and links dropped on it, and no file', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  await seed(page, { from: party(sid, 'Lexer'), body: 'Keep it?' })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-reply')).toBeVisible()
  // Every file the window saves for a message, counted
  await page.evaluate(() => {
    const w = window as any
    w.__saves = 0
    const save = w.__mock.agents.saveAttachment.bind(w.__mock.agents)
    w.__mock.agents.saveAttachment = (...a: unknown[]) => (w.__saves++, save(...a))
  })
  const drop = (kind: 'file' | 'text') =>
    page.evaluate((k) => {
      const target = document.querySelector('[data-testid="inbox-right"] [data-testid="input-dropzone"]')!
      const dt = new DataTransfer()
      if (k === 'file') dt.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }))
      else dt.setData('text/plain', 'see the brief')
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    }, kind)
  await drop('file')
  await drop('text')
  await expect(right(page).getByTestId('mail-reply')).toHaveValue(/^see the brief\s*$/)
  expect(await page.evaluate(() => (window as any).__saves as number)).toBe(0)
})

test('a half-written reply is the mail’s: it is there again when the Inbox opens again, and another mail’s box is empty', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const first = await seed(page, { from: party(sid, 'Lexer'), body: 'First?' })
  await seed(page, { from: party(sid, 'Lexer'), body: 'Second?' })
  await page.getByTestId('counter').click()
  await right(page).getByTestId('mail-reply').fill('Half a reply')
  // Closed by a press outside it: Esc in the box is the box's
  await page.getByTestId('inbox-backdrop').click({ position: { x: 5, y: 840 } })
  await expect(page.getByTestId('inbox')).toBeHidden()
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('Half a reply')
  await page.getByTestId(`mail-waiting-${first}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('First?')
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('')
})

test('typing in a reply box redraws the box, never the mail’s pane (docs/state-management.md)', async ({ page }) => {
  // Counts the renders of named components per commit, from React's devtools hook: a fiber rendered when it is a new
  // object in the committed tree and did work (a memo that bailed out is cloned without it)
  await page.addInitScript(() => {
    const NAMES = ['MailView', 'ReplyBox']
    const w = window as never as { __renders: Record<string, number>; __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
    w.__renders = Object.fromEntries(NAMES.map((n) => [n, 0]))
    let seen = new Set<unknown>()
    const nameOf = (f: any): string | undefined => f.type?.displayName ?? f.type?.name ?? f.elementType?.type?.name
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      isDisabled: false,
      supportsFiber: true,
      supportsFlight: false,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => {},
      sub: () => {},
      on: () => {},
      off: () => {},
      emit: () => {},
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: (_: unknown, root: any) => {
        const now = new Set<unknown>()
        const walk = (f: any) => {
          for (; f; f = f.sibling) {
            const name = nameOf(f)
            if (name && NAMES.includes(name)) {
              now.add(f)
              if (!seen.has(f) && f.flags & 1) w.__renders[name]! += 1
            }
            walk(f.child)
          }
        }
        walk(root.current)
        seen = now
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      setStrictMode: () => {},
    }
  })
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  await seed(page, { from: party(sid, 'Lexer'), body: 'Keep it?' })
  await page.getByTestId('counter').click()
  const box = right(page).getByTestId('mail-reply')
  await box.click()
  await page.evaluate(() => {
    const w = window as never as { __renders: Record<string, number> }
    for (const k of Object.keys(w.__renders)) w.__renders[k] = 0
  })
  await box.pressSequentially('abcde')
  await expect(box).toHaveValue('abcde')
  const renders = await page.evaluate(() => (window as never as { __renders: Record<string, number> }).__renders)
  // The counter works: the box renders per key
  expect(renders.ReplyBox).toBeGreaterThanOrEqual(5)
  expect(renders.MailView).toBe(0)
})

test('All mail stays open as the panel changes layout: narrow, a mail opened from it covers the list, and Back finds it open', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.setViewportSize({ width: 800, height: 720 })
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: 'Fixed it.', needsReply: false })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId('inbox-everything')).toHaveAttribute('data-fold', 'open')
  await page.getByTestId(`mail-row-${id}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Fixed it.')
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId('inbox-everything')).toHaveAttribute('data-fold', 'open')
})

test('↑ on the first row, the cursor on a mail, keeps the mail shown and reads it no second time', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: 'Merge now?' })
  await seed(page, { from: YOU, to: party(sid, 'Lexer'), body: 'Did WebKit pass?', needsReply: false, replyTo: id })
  // Every read of a mail the window makes, counted
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const read = mail.read.bind(mail)
    ;(window as any).__reads = 0
    mail.read = (...a: unknown[]) => (((window as any).__reads += 1), read(...a))
  })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Did WebKit pass?')
  const before = await page.evaluate(() => (window as any).__reads as number)
  await page.keyboard.press('k')
  await expect(right(page).getByTestId('mail-message')).toContainText('Did WebKit pass?')
  expect(await page.evaluate(() => (window as any).__reads as number)).toBe(before)
})

test('a read that failed with the cursor on its mail is tried again when the list is read again', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: 'Merge now?' })
  // The first read of a mail fails, as a dropped link would
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const read = mail.read.bind(mail)
    let failed = false
    mail.read = (...a: unknown[]) => (failed ? read(...a) : ((failed = true), Promise.reject(new Error('link down'))))
  })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('toast')).toContainText('Could not open this mail')
  await expect(right(page).getByTestId(`mail-bubble-${id}`)).toBeVisible()
  // The list read again (a reply arrives) reads the mail under the cursor again, which shows its reply
  const reply = await seed(page, { from: YOU, to: party(sid, 'Lexer'), body: 'Did WebKit pass?', needsReply: false, replyTo: id })
  await expect(right(page).getByTestId(`mail-bubble-${reply}`)).toContainText('Did WebKit pass?')
})

/** A session with a finished turn whose history the window has not read: its read waits for `__releaseHistory()`, or forever */
async function finishedUnread(page: Page): Promise<string> {
  const sid = await page.evaluate(() => {
    const w = window as any
    const m = w.__mock
    const project = Object.values(w.__store.getState().projects)[0] as { id: string; path: string }
    return m.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' }).then((info: any) => {
      const row = (seq: number, role: string, text: string) => ({ sessionId: info.id, seq, role, kind: 'text', payload: { text }, ts: Date.now() })
      const read = m.agents.loadMessages
      m.agents.loadMessages = (s: string, ...rest: unknown[]) =>
        s === info.id ? new Promise((done) => (w.__releaseHistory = () => done(read(s, ...rest)))) : read(s, ...rest)
      m.messages.set(info.id, [row(1, 'user', 'What changed?'), row(2, 'assistant', 'Two files.')])
      m.sessions.get(info.id).lastSeq = 2
      return info.id as string
    })
  })
  // Its turn ends once the window knows the session and shows another
  await expect.poll(() => page.evaluate((s) => !!(window as any).__store.getState().sessions[s], sid)).toBe(true)
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'state_change', sessionId: s, state: 'working' })
    m.emit({ type: 'turn_complete', sessionId: s })
    // The window heard of it with nothing stored; its summary now says two messages are, unread
    const w = window as any
    w.__store.setState((st: any) => ({ sessions: { ...st.sessions, [s]: { ...st.sessions[s], lastSeq: 2 } } }))
  }, sid)
  return sid
}

test('a finished turn’s answer shows its shape while the history is read, then the answer', async ({ page }) => {
  await wide(page)
  const sid = await finishedUnread(page)
  await page.getByTestId('counter').click()
  await page.getByTestId(`inbox-item-${sid}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer-loading')).toBeAttached()
  await expect(right(page).getByTestId('last-answer-none')).toHaveCount(0)
  await page.evaluate(() => (window as any).__releaseHistory())
  await expect(right(page).getByTestId('last-answer')).toHaveText(/Two files\./)
  await expect(right(page).getByTestId('last-answer-loading')).toHaveCount(0)
})

test('a finished turn’s history read that never answers is given up on after 10s, and says so', async ({ page }) => {
  await page.clock.install()
  await wide(page)
  const sid = await finishedUnread(page)
  await page.getByTestId('counter').click()
  await page.getByTestId(`inbox-item-${sid}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer-loading')).toBeAttached()
  await page.clock.runFor(9_000)
  await expect(right(page).getByTestId('last-answer-loading')).toBeAttached()
  await page.clock.runFor(1_500)
  await expect(right(page).getByTestId('last-answer-failed')).toContainText('Could not load the answer')
  await expect(right(page).getByTestId('last-answer-loading')).toHaveCount(0)
})
