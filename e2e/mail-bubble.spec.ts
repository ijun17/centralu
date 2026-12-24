import { test, expect } from '@playwright/test'
import { link } from './fixtures/sidebar-machines.js'
import { bubble, mailLine, party, PERSON, seed, twoSessions, unfold } from './fixtures/mail-lines.js'

test('Mail in a conversation is a bubble: the side says the direction, it tells who wrote it, and its session is a press away (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const fromPerson = await seed(page, { from: PERSON, to: party(sid, 'this'), body: 'Keep the *old* name.', needsReply: false })
  const fromAgent = await seed(page, { from: party(other, 'A session with a name far longer than any bubble in this window can hold on one line of its head, however wide it is drawn'), to: party(sid, 'this'), body: 'The **draft** is ready.', needsReply: false })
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
  await expect(bubble(page, beforeTheMark)).toHaveAttribute('data-sent', 'true')

  await unfold(bubble(page, fromAgent))
  await unfold(bubble(page, out))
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
  expect(agent.right).toBeLessThan(1)
  expect(sent.left).toBeLessThan(1)
  expect(sent.right).toBeGreaterThan(50)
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
  await unfold(bubble(page, toAgent))
  await expect(page.getByTestId(`mail-ask-choices-${toAgent}-1`)).toBeDisabled()
  await page.getByTestId(`mail-ask-choices-${ask}-2`).click()
  await expect(choices).toContainText('You chose')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-2`)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-1`)).toBeDisabled()
  await expect.poll(() => page.evaluate((id) => (window as any).__store.getState().mail.waiting.some((m: { id: string }) => m.id === id) as boolean, ask)).toBe(false)

  const answer = await page.evaluate((id) => (window as any).__mock.mail.read({ id }).then((r: any) => r.replies[0].id as string), ask)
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
  await page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: 'neither' }), ask)
  await expect(page.getByTestId(`mail-ask-choices-${ask}`)).toContainText('Answered')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-1`)).toBeDisabled()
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

test('Mail between agents is one folded line each, who and kind and none of its words, unread too, and opens to the whole mail and its session (#3013, #3047)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  await page.setViewportSize({ width: 360, height: 720 })
  const long = 'A first sentence that is far longer than what a narrow panel can hold on its one line. The rest\n\nof the **mail**.'
  const ids = [await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: long }), await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'Second. More.', needsReply: false })]
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const peek = mail.peek.bind(mail)
    mail.peek = async (q: { id: string }) => ({ mail: { ...(await peek(q)).mail, unread: true, kind: 'ask' } })
  })
  await mailLine(page, sid, ids)
  const [first, second] = ids.map((id) => bubble(page, id))
  await expect(first!.getByTestId('mark-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(first!.getByTestId('mail-line-summary')).toHaveText('From Parser · Ask')
  await expect(second!.getByTestId('mail-line-summary')).toHaveText('From Parser · Ask')
  await expect(page.getByTestId('mail-line-body')).toHaveCount(0)
  await expect(page.getByTestId('fold-line')).toHaveCount(0)
  await unfold(first!)
  await expect(first!.getByTestId('mail-line-body').locator('strong')).toHaveText('mail')
  await expect(second!.getByTestId('mail-line-body')).toHaveCount(0)
  await expect(first!.getByTestId('mail-line-reply')).toHaveCount(0)
  await first!.getByTestId('mail-line-session').click()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
})

test('A mail with a session on a linked computer tells the computer apart from the name, folded and opened (#3047)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const studio = await link(page, 'Studio')
  const away = await seed(page, { from: party(sid, 'this'), to: party(`${studio}.w1`, 'Work on mail on Studio'), body: 'Go on.', needsReply: false })
  const here = await seed(page, { from: party(other, 'Work on Studio'), to: party(sid, 'this'), body: 'Done.', needsReply: false })
  await mailLine(page, sid, [away], true)
  await mailLine(page, sid, [here])
  await unfold(bubble(page, away))
  for (const at of ['mail-line-summary', 'mail-line-head']) {
    await expect(bubble(page, away).getByTestId(at).getByTestId('mail-line-party')).toHaveText('Work on mail')
    await expect(bubble(page, away).getByTestId(at).getByTestId('mail-line-computer')).toHaveText('on Studio')
  }
  await expect(bubble(page, away).getByTestId('mail-line-summary')).toHaveAttribute('title', 'Work on mail on Studio')
  await expect(bubble(page, here).getByTestId('mail-line-party')).toHaveText('Work on Studio')
  await expect(bubble(page, here).getByTestId('mail-line-computer')).toHaveCount(0)
})

test('The computer beside a session name takes its own width, and stays whole beside a name that is cut (#3046)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const studio = await link(page, 'Studio')
  const long = 'Find out why the nightly import stops halfway and says nothing about it '.repeat(4).trim()
  const ids: string[] = []
  for (const name of ['Parser', long]) ids.push(await seed(page, { from: party(sid, 'this'), to: party(`${studio}.w${ids.length}`, `${name} on Studio`), body: 'Go on.', needsReply: false }))
  await mailLine(page, sid, ids, true)
  for (const id of ids) await unfold(bubble(page, id))
  const shown = (id: string, at: string) =>
    bubble(page, id).getByTestId(at).evaluate((line) => {
      const [name, computer] = ['mail-line-party', 'mail-line-computer'].map((part) => line.querySelector<HTMLElement>(`[data-testid="${part}"]`)!)
      const words = document.createRange()
      words.selectNodeContents(computer!)
      return { nameCut: name!.scrollWidth > name!.clientWidth, blankAfterComputer: Math.round(computer!.closest('[data-name-and-note]')!.getBoundingClientRect().right - words.getBoundingClientRect().right) }
    })
  for (const width of [1300, 380]) {
    await page.setViewportSize({ width, height: 720 })
    for (const at of ['mail-line-summary', 'mail-line-head']) {
      await expect.poll(() => shown(ids[0]!, at), `${at} at ${width} px`).toEqual({ nameCut: false, blankAfterComputer: 0 })
      await expect.poll(() => shown(ids[1]!, at), `${at} at ${width} px`).toEqual({ nameCut: true, blankAfterComputer: 0 })
    }
  }
})

test('In a narrow window a mail bubble writes its sender in full before the kind and the age, which take a second line (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  await page.setViewportSize({ width: 380, height: 720 })
  const id = await seed(page, { from: party(other, 'checkout retries'), to: party(sid, 'this'), body: 'The retries are capped at three, and the tests cover the last one.', needsReply: false })
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const peek = mail.peek.bind(mail)
    mail.peek = async ({ id: one }: { id: string }) => ({ mail: { ...(await peek({ id: one })).mail, kind: 'answer' } })
  })
  await mailLine(page, sid, [id])
  await unfold(bubble(page, id))
  const name = bubble(page, id).getByTestId('mail-line-session').getByTestId('mail-line-party')
  await expect(name).toHaveText('checkout retries')
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await expect(bubble(page, id).getByTestId('mail-line-head')).toContainText('Answer')
})

test('A mail bubble stays inside its column with an unbroken word, at a narrow width and a large text size', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  const { other, sid } = await twoSessions(page)
  const id = await seed(page, { from: party(other, 'A long session name that cannot fit'), to: party(sid, 'this'), body: `${'x'.repeat(300)} and more words after it`, needsReply: false })
  await mailLine(page, sid, [id])
  await page.evaluate(() => (document.documentElement.style.fontSize = '24px'))
  await unfold(bubble(page, id))
  await expect(bubble(page, id).getByTestId('mail-line-body')).toContainText('and more words after it')
  const over = await bubble(page, id).evaluate((row) => {
    const r = row.getBoundingClientRect()
    return [...row.querySelectorAll('[data-testid="mark-toggle"], [data-mail-by], [data-testid="mail-line-head"] > *')].filter((el) => {
      const b = el.getBoundingClientRect()
      return b.left < r.left - 1 || b.right > r.right + 1
    }).length
  })
  expect(over).toBe(0)
})

test('A mail the session sent shows once: its bubble, and not the call that sent it too (#2985)', async ({ page }) => {
  const { other, sid } = await twoSessions(page)
  const id = await seed(page, { from: party(sid, 'this'), to: party(other, 'Parser'), body: 'The port is 8080.', needsReply: false })
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'tool_call', sessionId: s, callId: 'c1', summary: { tool: 'mcp__centralu__mail', title: 'The port is 8080.', centralu: { tool: 'mail', label: 'Sent mail' } } }), sid)
  await expect(page.getByTestId('fold-line')).toHaveCount(1)
  await mailLine(page, sid, [id], true)
  await page.evaluate(([s, m]) => (window as any).__mock.emit({ type: 'tool_result', sessionId: s, callId: 'c1', ok: true, summary: `Sent to Parser (s1) as ${m}, a note. It needs no answer.` }), [sid, id] as const)
  await expect(bubble(page, id).getByTestId('mail-line-summary')).toHaveText('To Parser')
  await expect(page.getByTestId('fold-line')).toHaveCount(0)
})

test('A mail that could not be read is its one line with the reason, and opening it reads again (#2985)', async ({ page }) => {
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
  const toggle = page.locator('[data-mark="mail"]').getByTestId('mark-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(bubble(page, id).getByTestId('mail-line-summary')).toHaveText('From Parser')
  await expect(page.locator('[data-mark="mail"]')).toHaveCount(1)
  await expect(page.getByTestId('mail-line-failed')).toHaveCount(0)
})
