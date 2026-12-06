import { expect, test, type Page } from '@playwright/test'
import { openFolds } from './folds.js'
import { newSession, setup } from './project-screen.js'

/**
 * A session reaching past itself (#371, #561), on screen, driven through the mock platform with the events the host
 * sends: the consent card for using another project's app and the remembered pairs in Settings; the card of a session
 * start, which opens the session it started, and that session's "asked by" link back; a start on a linked machine's
 * card, told in the inbox; and the Assistant's children under its row.
 *
 * A function because it runs in Chromium and in WebKit (reach-cards-webkit.spec.ts) — the desktop app is WKWebView,
 * and the card answers by keyboard.
 */

async function emit(page: Page, sessionId: string, event: Record<string, unknown>) {
  await page.evaluate(([sid, e]) => (window as any).__mock.emit({ ...(e as object), sessionId: sid }), [sessionId, event] as const)
}

const projectId = (page: Page, name: string) =>
  page.evaluate((n) => Object.values((window as any).__store.getState().projects as Record<string, { id: string; name: string }>).find((p) => p.name === n)!.id, name)

async function start(page: Page): Promise<{ caller: string; consumer: string; toolkit: string }> {
  await setup(page, ['/tmp/consumer', '/tmp/toolkit'])
  const caller = await newSession(page, 'consumer')
  // A new session's composer has the keyboard (#528); the card's letter keys answer from outside a field
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  return { caller, consumer: await projectId(page, 'consumer'), toolkit: await projectId(page, 'toolkit') }
}

export function reachCardsTests(): void {
  test.describe("using another project's app (#371)", () => {
    test('the consent card asks in words, and "a" answers always for the pair', async ({ page }) => {
      const { caller, consumer, toolkit } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await emit(page, caller, {
        type: 'approval_request',
        requestId: 'xp-1',
        detail: {
          kind: 'project_access',
          from: { id: consumer, name: 'consumer' },
          to: { id: toolkit, name: 'toolkit' },
          text: 'use Board',
          app: { appId: 'board', name: 'Board' },
        },
      })
      const card = page.locator('[data-testid="approval-card"][data-kind="project_access"]')
      await expect(card).toBeVisible()
      await expect(card.getByTestId('approval-detail')).toHaveText('Let "consumer" use the app "Board" from "toolkit"?')
      await expect(card.getByTestId('approve-allow')).toContainText('Allow once')
      await expect(card.getByTestId('approve-always')).toContainText('Always for this pair')
      await expect(card.getByTestId('approve-deny')).toContainText('Deny')

      await page.keyboard.press('a')
      await expect
        .poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers))
        .toEqual([{ sessionId: caller, requestId: 'xp-1', decision: 'always' }])
      await expect(card).toHaveCount(0)
      await expect(page.getByText('Always allowed: consumer → toolkit. Revoke it in Settings.')).toBeVisible()
    })

    // #382: asking into a project the person has not trusted is allowed, and the card says so before they answer
    test('a card for an untrusted target says it is not trusted; a trusted one says nothing more', async ({ page }) => {
      const { caller, consumer, toolkit } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      const ask = (requestId: string, trusted: boolean) =>
        emit(page, caller, {
          type: 'approval_request',
          requestId,
          detail: {
            kind: 'project_access',
              from: { id: consumer, name: 'consumer' },
            to: { id: toolkit, name: 'toolkit', trusted },
            text: 'use Board',
            app: { appId: 'board', name: 'Board' },
          },
        })
      await ask('xp-u', false)
      const card = page.locator('[data-testid="approval-card"][data-kind="project_access"]')
      await expect(card.getByTestId('approval-detail')).toHaveText('Let "consumer" use the app "Board" from "toolkit" (not trusted)?')
      await expect(card.getByTestId('approval-untrusted')).toContainText('You have not trusted toolkit.')
      await page.keyboard.press('n')
      await expect(card).toHaveCount(0)

      await ask('xp-t', true)
      await expect(card.getByTestId('approval-detail')).toHaveText('Let "consumer" use the app "Board" from "toolkit"?')
      await expect(card.getByTestId('approval-untrusted')).toHaveCount(0)
    })

    // #700: a project on a linked machine is named with its machine, and nothing is remembered for it
    test('a card for a project on a linked machine names the machine and has no "always"', async ({ page }) => {
      const { caller, consumer } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await emit(page, caller, {
        type: 'approval_request',
        requestId: 'xp-m',
        detail: {
          kind: 'project_access',
          from: { id: consumer, name: 'consumer' },
          to: { id: 'win-pc.p-cc', name: 'cc', machine: 'Windows PC', trusted: true },
          text: 'use Board',
          app: { appId: 'board', name: 'Board' },
        },
      })
      const card = page.locator('[data-testid="approval-card"][data-kind="project_access"]')
      await expect(card.getByTestId('approval-detail')).toHaveText('Let "consumer" use the app "Board" from "cc" on "Windows PC"?')
      await expect(card.getByTestId('approve-always')).toHaveCount(0)
      await expect(card).toContainText('Nothing is remembered for a project on another machine')
      // The letter that answers "always" does nothing on this card
      await page.keyboard.press('a')
      await expect(card).toBeVisible()
      await page.keyboard.press('y')
      await expect
        .poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers))
        .toEqual([{ sessionId: caller, requestId: 'xp-m', decision: 'allow' }])
    })

    // #2633: a session starts work in another project with the sessions tool; its card opens the session its answer names
    test('Settings lists the pairs allowed always, and revoking one takes it off', async ({ page }) => {
      const { consumer, toolkit } = await start(page)
      await page.evaluate(
        ([c, t]) => {
          ;(window as any).__mock.consentsList = [
            { fromProjectId: c, fromName: 'consumer', toProjectId: t, toName: 'toolkit', kind: 'apps', decidedAt: Date.now() },
          ]
        },
        [consumer, toolkit] as const,
      )
      await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
      await page.getByTestId('settings-tab-permissions').click()
      const row = page.getByTestId(`project-consent-${consumer}>${toolkit}>apps`)
      await expect(row).toContainText('consumer may use the apps of toolkit')
      await page.getByTestId(`revoke-consent-${consumer}>${toolkit}>apps`).click()
      await expect(row).toHaveCount(0)
      await expect(page.getByTestId('project-consents-empty')).toBeVisible()
      expect(await page.evaluate(() => (window as any).__mock.consentsList)).toEqual([])
    })
  })

  /*
   * A session starting another agent (#561): with no card here (owner 12-06); on a linked machine, a card every time (#1038)
   */
  test.describe('starting another agent (#561)', () => {
    const agentCard = (page: Page, caller: string, consumer: string, requestId: string) =>
      emit(page, caller, {
        type: 'approval_request',
        requestId,
        detail: { kind: 'agent_start', project: { id: consumer, name: 'consumer' }, tool: 'Codex', preset: 'ask', text: 'write the parser', machine: 'Windows PC' },
      })

    test('a start\'s card opens the session it started, and the task shows who started it', async ({ page }) => {
      const { caller, consumer } = await start(page)
      const asked = 'd1e9a0b2-7c4f-4e1a-9b3d-5a6c7e8f9012'
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await emit(page, caller, {
        type: 'tool_call',
        callId: 'ask-1',
        summary: { tool: 'mcp__centralu__sessions', title: 'Export sprites', paths: [], centralu: { tool: 'sessions', label: 'Started a session' } },
      })
      await page.evaluate(
        ([d, p]) =>
          (window as any).__mock.emit({
            type: 'session_created',
            sessionId: d,
            session: { id: d, projectId: p, tool: 'claude', externalId: null, name: 'Sprites', autoNamed: false, state: 'working', createdAt: Date.now() },
          }),
        [asked, consumer] as const,
      )
      await emit(page, asked, { type: 'user_message', seq: 1, text: 'Export sprites', from: { sessionId: caller, name: 'consumer session' } })

      // Running, the card says so and names no session yet
      await openFolds(page)
      const card = page.getByTestId('tool-card').first()
      await expect(card.getByTestId('centralu-call-label')).toHaveText('Started a session')
      await expect(card.getByTestId('tool-card-title')).toHaveText('Export sprites')
      await expect(card.getByTestId('centralu-call-running')).toBeVisible()
      await expect(card.getByTestId('centralu-call-open')).toHaveCount(0)

      // The answer names the session by its short id: the card opens it, and its words are one click away
      await emit(page, caller, {
        type: 'tool_result',
        callId: 'ask-1',
        ok: true,
        summary: 'Started "Sprites" (d1e9a0b2) in consumer. Its report comes to you by mail; meanwhile do other work or end your turn.',
      })
      await expect(card.getByTestId('centralu-call-running')).toHaveCount(0)
      await expect(card.getByTestId('tool-card-output')).toHaveCount(0)
      await card.getByTestId('tool-card-toggle').click()
      await expect(card.getByTestId('tool-card-output')).toContainText('Started "Sprites"')
      await card.getByTestId('centralu-call-open').click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(asked)
      await expect(page.getByText('Export sprites', { exact: false })).toBeVisible()
      await expect(page.getByTestId('msg-user-from')).toHaveText('consumer session')
      await expect(page.getByTestId('session-more')).toHaveCount(0)
    })

    /*
     * #853: the Assistant starts sessions outside any project, with no card (owner 12-06), and the session it started hangs
     * under its row, the one place a session with no project and no app has.
     */
    test("the Assistant's child hangs under its row", async ({ page }) => {
      await setup(page, ['/tmp/consumer'])
      const orc = await page.evaluate(async () => (await (window as any).__mock.agents.assistant()) as Record<string, unknown>)
      await page.getByTestId('assistant-button').click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().assistantId)).toBe(orc.id)
      await page.evaluate((o) => {
        const child = { ...o, id: 'orc-child-1', kind: 'worker', name: 'Look up the release notes', askedBy: o.id }
        ;(window as any).__mock.emit({ type: 'session_created', sessionId: child.id, session: child })
      }, orc)
      // The Assistant page is already open, so its new child row is shown under the button
      const row = page.getByTestId('assistant-children').getByTestId('assistant-child-row-orc-child-1')
      await expect(row).toContainText('Look up the release notes')
      await row.click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe('orc-child-1')

      // Its ⋯ menu archives it through the same dialog as a project's session (#994 review)
      await row.hover()
      await page.getByTestId('session-menu-orc-child-1').click()
      await page.getByTestId('delete-session-orc-child-1').click()
      await expect(page.getByTestId('confirm-delete')).toBeVisible()
    })

    // #994 review: a child whose assistant was replaced kept no row
    test('a child whose assistant is gone keeps a row, among the earlier ones', async ({ page }) => {
      await setup(page, ['/tmp/consumer'])
      const orc = await page.evaluate(async () => (await (window as any).__mock.agents.assistant()) as Record<string, unknown>)
      await page.evaluate((o) => {
        const child = { ...o, id: 'orc-child-2', kind: 'worker', name: 'An older lookup', askedBy: 'orc-gone' }
        ;(window as any).__mock.emit({ type: 'session_created', sessionId: child.id, session: child })
      }, orc)
      await page.getByTestId('assistant-button').click()
      await expect(page.getByTestId('assistant-children-earlier')).toHaveText('Started by an earlier assistant')
      await expect(page.getByTestId('assistant-child-row-orc-child-2')).toContainText('An older lookup')
    })

    /*
     * #673: the person was looking at another session and never saw the card, so the session worked alone. The cards in
     * the top right are gone (owner, 2026-10-18): the request is written out in the inbox's capsule and stands in the
     * inbox, on screen or not, until it is answered.
     */
    const agentNotice = (page: Page, id: string) =>
      page.evaluate(
        (sid) => ((window as any).__store.getState().notices as { sessionId: string; kind: string }[]).some((n) => n.sessionId === sid && n.kind === 'agent_start'),
        id,
      )
    const nameOf = (page: Page, id: string) => page.evaluate((sid) => (window as any).__store.getState().sessions[sid].name as string, id)

    test('a card raised in a session off screen is told in the inbox capsule, and the inbox opens it', async ({ page }) => {
      const { caller, consumer } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      // The person moves on to another session
      const other = await newSession(page, 'consumer')
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
      await agentCard(page, caller, consumer, 'ag-off')
      await expect(page.getByTestId('inbox-peek')).toHaveText(`${await nameOf(page, caller)} wants to start an agent`)
      await expect(page.getByTestId('notice')).toHaveCount(0)
      await page.getByTestId('counter').click()
      await page.getByTestId(`inbox-item-${caller}`).click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(caller)
      await expect(page.locator('[data-testid="approval-card"][data-kind="agent_start"]')).toBeVisible()
      // Opening it does not answer it: the notice stands until the card is answered
      expect(await agentNotice(page, caller)).toBe(true)
    })

    test('a card answered elsewhere takes its notice away', async ({ page }) => {
      const { caller, consumer } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await newSession(page, 'consumer')
      await agentCard(page, caller, consumer, 'ag-else')
      await expect.poll(() => agentNotice(page, caller)).toBe(true)
      // Another window answered it, or the session withdrew it
      await emit(page, caller, { type: 'approval_resolved', requestId: 'ag-else', decision: 'allow' })
      await expect.poll(() => agentNotice(page, caller)).toBe(false)
    })

    test('a card raised in the session on screen is told in the capsule too, in its own words', async ({ page }) => {
      const { caller, consumer } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await agentCard(page, caller, consumer, 'ag-on')
      await expect(page.locator('[data-testid="approval-card"][data-kind="agent_start"]')).toBeVisible()
      await expect(page.getByTestId('inbox-peek')).toHaveText(`${await nameOf(page, caller)} wants to start an agent`)
      await expect(page.getByTestId('notice')).toHaveCount(0)
    })

    test('the child links back to the session that started it, by name', async ({ page }) => {
      const { caller, consumer } = await start(page)
      await page.evaluate(
        ([d, p, c]) =>
          (window as any).__mock.emit({
            type: 'session_created',
            sessionId: d,
            session: { id: d, projectId: p, tool: 'codex', externalId: null, name: 'write the parser', autoNamed: false, state: 'working', createdAt: Date.now(), askedBy: c },
          }),
        ['child-1', consumer, caller] as const,
      )
      await page.evaluate(() => (window as any).__store.getState().focusSession('child-1'))
      // Named like every other ⋯: by the session it acts on
      await expect(page.getByTestId('session-more')).toHaveAttribute('aria-label', 'Actions for write the parser')
      await page.getByTestId('session-more').click()
      const back = page.getByTestId('asked-by-back')
      await expect(back).toContainText('Go back to')
      await back.click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(caller)
    })

  })
}
