import { test, expect, type Page } from '@playwright/test'
import { nextFrames } from './fixtures/control.js'
import { link } from './fixtures/sidebar-machines.js'
import { openFolds } from './fixtures/folds.js'
import { bubble, mailLine, party, PERSON, rename, seed, twoSessions } from './fixtures/mail-lines.js'

const ranCall = (page: Page, sid: string, callId: string) =>
  page.evaluate(
    ([sessionId, id]) => {
      ;(window as any).__mock.emit({ type: 'tool_call', sessionId, callId: id, summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
      ;(window as any).__mock.emit({ type: 'tool_result', sessionId, callId: id, ok: true, summary: 'ok' })
    },
    [sid, callId] as const,
  )

test('Mail in a conversation is a bubble: the side says the direction, it tells who wrote it, and its session is a press away (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const fromPerson = await seed(page, { from: PERSON, to: party(sid, 'this'), body: 'Keep the *old* name.', needsReply: false })
  await rename(page, other, 'A session with a name far longer than any bubble in this window can hold on one line of its head, however wide it is drawn')
  const fromAgent = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'The **draft** is ready.', needsReply: false })
  const out = await seed(page, { from: party(sid, 'this'), to: party(other, 'Parser'), body: 'Thanks.', needsReply: false })
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const peek = mail.peek.bind(mail)
    ;(window as any).__reads = 0
    mail.peek = (...a: unknown[]) => (((window as any).__reads += 1), peek(...a))
  })
  await mailLine(page, sid, [fromPerson, fromAgent, 'mock.m_gone'])
  await mailLine(page, sid, [out], true)
  const beforeTheMark = await seed(page, { from: party(sid, 'this'), to: party(other, 'Parser'), body: 'Sent before mails were marked.', needsReply: false })
  await mailLine(page, sid, [beforeTheMark])
  await openFolds(page)
  await expect(bubble(page, beforeTheMark)).toHaveAttribute('data-sent', 'true')
  await expect(bubble(page, fromAgent).locator('strong')).toHaveText('draft')
  await expect(bubble(page, fromPerson)).toContainText('Keep the *old* name.')
  await expect(page.getByTestId('mail-line-gone')).toHaveText('1 message is no longer kept')
  await expect(bubble(page, out).getByTestId('mail-line-head')).toContainText('To')
  await expect(bubble(page, fromPerson).getByTestId('mark-toggle')).toHaveCount(0)

  const look = (id: string) =>
    bubble(page, id).evaluate((row) => {
      const box = row.querySelector('[data-mail-by]')!
      const head = row.querySelector('[data-testid="mail-line-head"]')!
      const [r, b, h] = [row, box, head].map((el) => el.getBoundingClientRect())
      return { left: b!.left - r!.left, right: r!.right - b!.right, by: box.getAttribute('data-mail-by'), headInside: h!.top >= b!.top && h!.right <= b!.right }
    })
  const [person, agent, sent] = [await look(fromPerson), await look(fromAgent), await look(out)]
  expect(person.right).toBeLessThan(1)
  expect(person.left).toBeGreaterThan(50)
  for (const one of [agent, sent]) expect(Math.max(one.left, one.right)).toBeLessThan(1)
  expect([person.by, agent.by, sent.by]).toEqual(['person', 'other', 'other'])
  for (const one of [person, agent, sent]) expect(one).toMatchObject({ headInside: true })

  await expect(bubble(page, fromPerson).getByTestId('mail-line-session')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__reads as number)).toBe(5)
  await bubble(page, out).getByTestId('mail-line-session').click()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
})

test('A mail to the person can be answered from its bubble while it waits, then shows which choice was picked (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', choices: ['main', 'release'] })
  const toAgent = await seed(page, { from: party(sid, 'this'), to: party(other, 'Parser'), body: 'Which port?', choices: ['80', '90'] })
  await mailLine(page, sid, [ask], true)
  await mailLine(page, sid, [toAgent], true)
  const choices = page.getByTestId(`mail-ask-choices-${ask}`)
  await expect(choices).toContainText('Waiting for your answer')
  await openFolds(page)
  await expect(page.getByTestId(`mail-ask-choices-${toAgent}-1`)).toBeDisabled()
  await page.getByTestId(`mail-ask-choices-${ask}-2`).click()
  await expect(choices).toContainText('You chose')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-2`)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-1`)).toBeDisabled()
  await expect.poll(() => page.evaluate((id) => (window as any).__store.getState().mail.waiting.some((m: { id: string }) => m.id === id) as boolean, ask)).toBe(false)

  const answer = await page.evaluate((id) => (window as any).__mock.mail.read({ id }).then((r: any) => r.chain.at(-1).id as string), ask)
  await mailLine(page, sid, [answer])
  await expect(bubble(page, answer)).toContainText('From')
  await page.evaluate((s) => (window as any).__store.getState().focusSession(s), other)
  await expect(choices).toHaveCount(0)
  await page.evaluate((s) => (window as any).__store.getState().focusSession(s), sid)
  await expect(choices).toContainText('You chose')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-2`)).toHaveAttribute('aria-pressed', 'true')
})

test('A mail answered in the Inbox closes its choices in the conversation (#2985)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', choices: ['main', 'release'] })
  await mailLine(page, sid, [ask], true)
  await expect(page.getByTestId(`mail-ask-choices-${ask}-1`)).toBeEnabled()
  const { id: answer } = await page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: 'neither' }) as Promise<{ id: string }>, ask)
  await expect(page.getByTestId(`mail-ask-choices-${ask}`)).toContainText('Answered')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-1`)).toBeDisabled()
  await mailLine(page, sid, [answer])
  await expect(page.getByTestId(`mail-ask-choices-${ask}-own-words`)).toHaveText('neither')
})

const LONG = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the draft`)
for (const [what, body] of [
  ['paragraphs', LONG.join('\n\n')],
  ['a table', `| Part | State |\n| --- | --- |\n${LONG.map((l) => `| ${l} | done |`).join('\n')}`],
] as const) {
  test(`A long mail of ${what} to or from the person stands whole in the conversation, with no button to open the rest (#3013)`, async ({ page }) => {
    const { sid } = await twoSessions(page)
    const toPerson = await seed(page, { from: party(sid, 'this'), body, needsReply: false })
    const fromPerson = await seed(page, { from: PERSON, to: party(sid, 'this'), body, needsReply: false })
    await mailLine(page, sid, [toPerson], true)
    await mailLine(page, sid, [fromPerson])
    for (const id of [toPerson, fromPerson]) {
      const text = bubble(page, id).getByTestId('mail-line-body')
      await expect(text).toContainText('Line 40 of the draft')
      expect(await text.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
      expect(await text.evaluate((el) => el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThan(30)
      await expect(bubble(page, id).getByRole('button', { name: 'Show all' })).toHaveCount(0)
    }
  })
}

test('Mail between agents joins the run of calls around it, and an opened run has each as its whole bubble, with its session a press away (#3099)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const ids = [await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'The draft.\n\nThe rest of the **mail**.' }), await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'Second.', needsReply: false })]
  await ranCall(page, sid, 'c1')
  await mailLine(page, sid, ids)
  await ranCall(page, sid, 'c2')
  await expect(page.getByTestId('fold-summary')).toHaveText('2 tools · 2 mails')
  await expect(page.locator('[data-mail], event-line[kind="mail"]')).toHaveCount(0)
  await openFolds(page)
  await expect(bubble(page, ids[0]!).getByTestId('mail-line-body').locator('strong')).toHaveText('mail')
  await expect(bubble(page, ids[1]!).getByTestId('mail-line-body')).toHaveText('Second.')
  await expect(page.getByTestId('mail-line-reply')).toHaveCount(0)
  await bubble(page, ids[0]!).getByTestId('mail-line-session').click()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
})

test('A mail that arrives in a running turn comes in where it stays: one of an agent only ever in the run, one of the person never in it (#3099)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const fromAgent = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'The port is 8080.', needsReply: false })
  const fromPerson = await seed(page, { from: PERSON, to: party(sid, 'this'), body: 'Use 9090.', needsReply: false })
  await page.evaluate(() => {
    const w = window as any
    const mail = w.__mock.mail
    const peek = mail.peek.bind(mail)
    w.__asked = []
    w.__drawn = []
    mail.peek = (q: { id: string }) => {
      w.__asked.push(q.id)
      return new Promise((answer) => (w.__answer = answer)).then(() => peek(q))
    }
    const draw = () => {
      const now = [...document.querySelectorAll('[data-testid="chat-stream"] :is([data-testid="fold-summary"], [data-mail], event-line[kind="mail"])')].map((el) => el.getAttribute('data-mail') ?? el.textContent).join(' | ')
      if (w.__drawn.at(-1) !== now) w.__drawn.push(now)
    }
    new MutationObserver(draw).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const drawn = () => page.evaluate(() => (window as any).__drawn as string[])
  const arrives = async (id: string) => {
    await mailLine(page, sid, [id])
    await expect.poll(() => page.evaluate(() => (window as any).__asked.at(-1) as string)).toBe(id)
    await nextFrames(page, 5)
    await page.evaluate(() => (window as any).__answer())
  }
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'tool_call', sessionId: s, callId: 'c1', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } }), sid)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool')
  await arrives(fromAgent)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool · 1 mail')
  await arrives(fromPerson)
  await expect(bubble(page, fromPerson)).toBeVisible()
  expect((await drawn()).filter(Boolean)).toEqual(['1 tool', '1 tool · 1 mail', `1 tool · 1 mail | ${fromPerson}`])
})

test('A search hit on a mail in a folded run opens the run (#3099)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const id = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'The port is 8080.', needsReply: false })
  await ranCall(page, sid, 'c1')
  await page.evaluate(([s, messageId]) => (window as any).__mock.emit({ type: 'notice', sessionId: s, seq: 4, level: 'info', from: 'Centralu', label: 'mail', text: '1 message', mail: [{ messageId }] }), [sid, id] as const)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool · 1 mail')
  await page.evaluate((s) => (window as any).__store.getState().openSearchHit(s, 4), sid)
  await expect(bubble(page, id)).toBeInViewport()
})

test('A mail with a session on a linked computer tells the computer apart from the name (#3047)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const studio = await link(page, 'Studio')
  const away = await seed(page, { from: party(sid, 'this'), to: party(`${studio}.w1`, 'Work on mail on Studio'), body: 'Go on.', needsReply: false })
  await rename(page, other, 'Work on Studio')
  const here = await seed(page, { from: party(other, 'Work on Studio on Desk'), to: party(sid, 'this'), body: 'Done.', needsReply: false })
  await mailLine(page, sid, [away], true)
  await mailLine(page, sid, [here])
  await openFolds(page)
  await expect(bubble(page, away).getByTestId('mail-line-party')).toHaveText('Work on mail')
  await expect(bubble(page, away).getByTestId('mail-line-computer')).toHaveText('on Studio')
  await expect(bubble(page, away).getByTitle('Work on mail on Studio')).toBeVisible()
  await expect(bubble(page, here).getByTestId('mail-line-party')).toHaveText('Work on Studio')
  await expect(bubble(page, here).getByTestId('mail-line-computer')).toHaveCount(0)
})

test('A mail in an open conversation says the new name of its session as soon as it is renamed (#3021)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  await rename(page, other, 'Parser')
  const id = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'Done.', needsReply: false })
  await mailLine(page, sid, [id])
  await openFolds(page)
  const name = bubble(page, id).getByTestId('mail-line-party')
  await expect(name).toHaveText('Parser')
  await rename(page, other, 'Lexer')
  await expect(name).toHaveText('Lexer')
  await expect(bubble(page, id).getByTitle('Open Lexer')).toBeVisible()
})

test('The computer beside a session name takes its own width, and stays whole beside a name that is cut (#3046)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const studio = await link(page, 'Studio')
  const long = 'Find out why the nightly import stops halfway and says nothing about it '.repeat(4).trim()
  const ids: string[] = []
  for (const name of ['Parser', long]) ids.push(await seed(page, { from: party(sid, 'this'), to: party(`${studio}.w${ids.length}`, `${name} on Studio`), body: 'Go on.', needsReply: false }))
  await mailLine(page, sid, ids, true)
  await openFolds(page)
  const shown = (id: string) =>
    bubble(page, id).getByTestId('mail-line-head').evaluate((line) => {
      const [name, computer] = ['mail-line-party', 'mail-line-computer'].map((part) => line.querySelector<HTMLElement>(`[data-testid="${part}"]`)!)
      const words = document.createRange()
      words.selectNodeContents(computer!)
      return { nameCut: name!.scrollWidth > name!.clientWidth, blankAfterComputer: Math.round(computer!.closest('[data-name-and-note]')!.getBoundingClientRect().right - words.getBoundingClientRect().right) }
    })
  for (const width of [1300, 380]) {
    await page.setViewportSize({ width, height: 720 })
    await expect.poll(() => shown(ids[0]!), `at ${width} px`).toEqual({ nameCut: false, blankAfterComputer: 0 })
    await expect.poll(() => shown(ids[1]!), `at ${width} px`).toEqual({ nameCut: true, blankAfterComputer: 0 })
  }
})

test('In a narrow window a mail bubble writes its sender in full before the kind and the age, which take a second line (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  await page.setViewportSize({ width: 380, height: 720 })
  await rename(page, other, 'checkout retries')
  const id = await seed(page, { from: party(other, 'checkout retries'), to: party(sid, 'this'), body: 'The retries are capped at three, and the tests cover the last one.', needsReply: false })
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const peek = mail.peek.bind(mail)
    mail.peek = async ({ id: one }: { id: string }) => ({ mail: { ...(await peek({ id: one })).mail, kind: 'answer' } })
  })
  await mailLine(page, sid, [id])
  await openFolds(page)
  const name = bubble(page, id).getByTestId('mail-line-session').getByTestId('mail-line-party')
  await expect(name).toHaveText('checkout retries')
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await expect(bubble(page, id).getByTestId('mail-line-head')).toContainText('Answer')
})

test('A mail bubble stays inside its column with an unbroken word, at a narrow width and a large text size', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  const { other, sid } = await twoSessions(page)
  await rename(page, other, 'A long session name that cannot fit')
  const id = await seed(page, { from: party(other, 'A long session name that cannot fit'), to: party(sid, 'this'), body: `${'x'.repeat(300)} and more words after it`, needsReply: false })
  await mailLine(page, sid, [id])
  await page.evaluate(() => (document.documentElement.style.fontSize = '24px'))
  await openFolds(page)
  await expect(bubble(page, id).getByTestId('mail-line-body')).toContainText('and more words after it')
  const over = await bubble(page, id).evaluate((row) => {
    const r = row.getBoundingClientRect()
    return [...row.querySelectorAll('[data-mail-by], [data-testid="mail-line-head"] > *')].filter((el) => {
      const b = el.getBoundingClientRect()
      return b.left < r.left - 1 || b.right > r.right + 1
    }).length
  })
  expect(over).toBe(0)
})

test('A mail the session sent shows once: its bubble, and not the call that sent it too (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  await rename(page, other, 'Parser')
  const id = await seed(page, { from: party(sid, 'this'), to: party(other, 'Parser'), body: 'The port is 8080.', needsReply: false })
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'tool_call', sessionId: s, callId: 'c1', summary: { tool: 'mcp__centralu__mail', title: 'The port is 8080.', centralu: { tool: 'mail', label: 'Sent mail' } } }), sid)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool')
  await mailLine(page, sid, [id], true)
  await page.evaluate(([s, m]) => (window as any).__mock.emit({ type: 'tool_result', sessionId: s, callId: 'c1', ok: true, summary: `Sent to Parser (s1) as ${m}, a note. It needs no answer.` }), [sid, id] as const)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 mail')
  await openFolds(page)
  await expect(bubble(page, id).getByTestId('mail-line-head')).toContainText('Parser')
  await expect(page.getByTestId('tool-card')).toHaveCount(0)
})

test('A mail that could not be read is one line in the run with the reason, and opening it reads again in place (#2985, #3099)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const id = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'The port is 8080.', needsReply: false })
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const peek = mail.peek.bind(mail)
    mail.peek = () => {
      mail.peek = peek
      return Promise.reject(new Error('link down'))
    }
  })
  await mailLine(page, sid, [id])
  await expect(page.getByTestId('fold-summary')).toHaveText('1 mail')
  await openFolds(page)
  const toggle = page.locator('event-line[kind="mail"]').getByTestId('mark-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(bubble(page, id).getByTestId('mail-line-body')).toHaveText('The port is 8080.')
  await expect(page.locator('event-line[kind="mail"]')).toHaveCount(0)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 mail')
  await expect(page.getByTestId('mail-line-failed')).toHaveCount(0)
})
