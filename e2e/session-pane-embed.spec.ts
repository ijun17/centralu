import { expect, test, type Page } from '@playwright/test'

/**
 * SessionPane put inside another screen (the Inbox's coming right half), on the design gallery's SessionPane entry: the same
 * session drawn four times, header full or compact by composer session or reply, on the gallery's seeded mock
 * (apps/web/src/design/conversation.ts). Each case fails with its piece of the pane taken out: a reply box that sends a turn,
 * a reply draft passed down through the pane, a compact header that changes the conversation, a reply box that takes a file.
 */

type Spied = { answers: unknown[][]; sends: unknown[][]; saves: number }

/** The mock's mail.answer, agents.send and saveAttachment, counted where the page calls them */
async function spy(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __spied: Spied }
    const mock = w.__mock
    w.__spied = { answers: [], sends: [], saves: 0 }
    const answer = mock.mail.answer.bind(mock.mail)
    mock.mail.answer = (...a: unknown[]) => (w.__spied.answers.push(a), answer(...a))
    const send = mock.agents.send.bind(mock.agents)
    mock.agents.send = (...a: unknown[]) => (w.__spied.sends.push(a), send(...a))
    const save = mock.agents.saveAttachment.bind(mock.agents)
    mock.agents.saveAttachment = (...a: unknown[]) => (w.__spied.saves++, save(...a))
  })
}
const spied = (page: Page) => page.evaluate(() => (window as never as { __spied: Spied }).__spied)

const pane = (page: Page, header: 'full' | 'compact', composer: 'session' | 'reply') => page.getByTestId(`gallery-pane-${header}-${composer}`)

async function open(page: Page): Promise<void> {
  await page.goto('/design.html#entry-sessionpane')
  await expect(pane(page, 'compact', 'reply').getByTestId('mail-reply')).toBeVisible()
  await spy(page)
}

test('a reply box sends to the mail, never to the session, and a refused reply stays in the box', async ({ page }) => {
  await open(page)
  const box = pane(page, 'compact', 'reply').getByTestId('mail-reply')
  await expect(box).toHaveAttribute('placeholder', 'Reply')
  await expect(box).toHaveAccessibleName('Your reply')
  // Not the session's composer: the approval card takes its mod+⇧ keys from `data-composer-session` only
  await expect(box).not.toHaveAttribute('data-composer-session')
  await expect(pane(page, 'compact', 'reply').getByTestId('attach-open')).toHaveCount(0)

  // Refused first: the words stay, the host's words are the toast
  await page.evaluate(() => {
    const mock = (window as never as { __mock: any }).__mock
    const answer = mock.mail.answer
    mock.mail.answer = async () => {
      mock.mail.answer = answer
      throw Object.assign(new Error('That mail no longer waits on a reply.'), { code: 'refused' })
    }
  })
  await box.fill('The first one')
  await box.press('Enter')
  await expect.poll(() => page.evaluate(() => (window as never as { __store: any }).__store.getState().toast)).toBe('That mail no longer waits on a reply.')
  await expect(box).toHaveValue('The first one')

  await box.press('Enter')
  await expect(box).toHaveValue('')
  const { answers, sends } = await spied(page)
  // A mail with choices: words pick none of them (choice 0, design §5.2)
  expect(answers).toEqual([[expect.stringMatching(/^mock\.m_/), 'The first one', 0]])
  expect(sends).toEqual([])
})

test('a reply draft is the mail’s, and the session’s composer beside it keeps its own', async ({ page }) => {
  await open(page)
  await pane(page, 'compact', 'reply').getByTestId('mail-reply').fill('Half a reply')
  await pane(page, 'full', 'session').getByTestId('prompt-input').fill('A turn')
  // The other reply box shows the same mail's draft; the session's composers share the session's
  await expect(pane(page, 'full', 'reply').getByTestId('mail-reply')).toHaveValue('Half a reply')
  await expect(pane(page, 'compact', 'session').getByTestId('prompt-input')).toHaveValue('A turn')
  const drafts = await page.evaluate(() => {
    const s = (window as never as { __store: any }).__store.getState()
    return { reply: Object.values(s.replyDrafts).map((d: any) => d.text), session: Object.values(s.drafts).map((d: any) => d.text) }
  })
  expect(drafts).toEqual({ reply: ['Half a reply'], session: ['A turn'] })
})

test('typing in a reply box re-renders the composer, never the pane or the conversation (docs/state-management.md)', async ({ page }) => {
  // Counts the renders of named components per commit, from React's devtools hook: a fiber rendered when it is a new
  // object in the committed tree and did work (a memo that bailed out is cloned without it)
  await page.addInitScript(() => {
    const NAMES = ['SessionPane', 'ChatStream', 'Composer']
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
  await open(page)
  const box = pane(page, 'compact', 'reply').getByTestId('mail-reply')
  await box.click()
  // Counted once the full panes have read the session (their 3 seconds in view): that redraws every conversation, and is not typing's
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sessions: Record<string, { lastReadSeq: number; lastSeq: number }> = (window as any).__store.getState().sessions
        return Object.values(sessions).every((s) => s.lastReadSeq >= s.lastSeq)
      }),
    )
    .toBe(true)
  await page.evaluate(() => {
    const w = window as never as { __renders: Record<string, number> }
    for (const k of Object.keys(w.__renders)) w.__renders[k] = 0
  })
  await box.pressSequentially('abcde')
  await expect(box).toHaveValue('abcde')
  const renders = await page.evaluate(() => (window as never as { __renders: Record<string, number> }).__renders)
  // The counter works: the composers showing this mail's draft (this box and the other reply box) render per key
  expect(renders.Composer).toBeGreaterThanOrEqual(5)
  expect({ SessionPane: renders.SessionPane, ChatStream: renders.ChatStream }).toEqual({ SessionPane: 0, ChatStream: 0 })
})

test('the compact header leaves the conversation as the full header draws it', async ({ page }) => {
  await open(page)
  const stream = (header: 'full' | 'compact') =>
    pane(page, header, 'session')
      .getByTestId('chat-stream')
      .evaluate((el) => ({ text: (el as HTMLElement).innerText, parts: [...el.querySelectorAll('[data-testid]')].map((x) => x.getAttribute('data-testid')) }))
  const full = await stream('full')
  expect(full.text).toContain('I mailed you to pick one.')
  expect(await stream('compact')).toEqual(full)
  // Which session, of which project, and the way to its screen; nothing that moves the window or changes the session
  const compact = pane(page, 'compact', 'session')
  await expect(compact.getByTestId('pane-header-compact')).toContainText('Pick the hero copy')
  await expect(compact.getByTestId('pane-compact-project')).toHaveText('landing-site')
  await expect(compact.getByTestId('pane-open-session')).toHaveText('Open session')
  await expect(compact.getByTestId('restart-session')).toHaveCount(0)
  await expect(compact.getByTestId('pane-header')).toHaveCount(0)
})

test('a reply box takes text and links dropped on it, and no file', async ({ page }) => {
  await open(page)
  const reply = pane(page, 'compact', 'reply')
  const drop = (where: string, kind: 'file' | 'text') =>
    page.evaluate(
      ({ where, kind }) => {
        const target = document.querySelector(where)!
        const dt = new DataTransfer()
        if (kind === 'file') dt.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }))
        else dt.setData('text/plain', 'see the brief')
        for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
      },
      { where, kind },
    )
  const box = '[data-testid="gallery-pane-compact-reply"] [data-testid="input-dropzone"]'
  await drop(box, 'file')
  // On the pane too: a folded composer takes the pane's drop
  await drop('[data-testid="gallery-pane-compact-reply"] [data-testid="chat-stream"]', 'file')
  await drop(box, 'text')
  await expect(reply.getByTestId('mail-reply')).toHaveValue(/^see the brief\s*$/)
  expect((await spied(page)).saves).toBe(0)
  await expect(reply.getByTestId('pane-drop-target')).toHaveCount(0)

  // The session's composer beside it still takes the file
  await drop('[data-testid="gallery-pane-compact-session"] [data-testid="input-dropzone"]', 'file')
  await expect.poll(async () => (await spied(page)).saves).toBe(1)
})
