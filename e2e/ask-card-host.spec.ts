import { expect, test } from '@playwright/test'
import { PERSON, sessionAddress } from '../packages/agent-host/src/kernel/address.js'
import { hubSelfId } from '../packages/agent-host/src/links/self-id.js'
import { RECOVERY_RELAY_PORT, Relay, freePort, hostCall, seedSession, startHost, withStore, workspace, type RealHost } from './fixtures/real-host.js'

/**
 * A question a session mailed the person, answered in words in the Inbox's reply box (#2327, B17), against a real host: the words reach the session as the answer to
 * that question (`replyTo` names it), not as a new message, and the question no longer waits. Runs in the `recovery` project, whose UI is built against
 * the relay on 5178.
 */

const PROJECT = 'p-ask'
const SESSION = 's-ask'
const QUESTION = 'hub-aaaaaaaa.m_01ARZ3NDEKTSV4RRFFQ69G5F02'

test('a written answer in the reply box reaches the session as the answer to that question (#2327)', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    // A session of this host: the person's answer to one on another computer goes another way (#1987)
    const asker = sessionAddress(hubSelfId(store), SESSION)
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'ask', trusted: true })
    seedSession(store, PROJECT, SESSION, 'alpha')
    // The session asks the person, with two choices, as its mail tool writes a question
    const at = Date.now() - 5_000
    store.mailbox.messages.insert(
      {
        id: QUESTION,
        sender: asker,
        senderProject: PROJECT,
        kind: 'message',
        needsReply: true,
        replyTo: null,
        causeId: null,
        depth: 0,
        urgent: false,
        body: 'Should the commit say what changed, or why?',
        facts: {},
        choices: ['What changed', 'Why'],
        subject: 'Commit message',
        dedupeKey: null,
        origin: 'mail',
        legacyThread: null,
        createdAt: at,
      },
      [{ recipient: PERSON, dueAt: at }],
    )
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  let host!: RealHost
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await page.getByTestId('counter').click()
    // The mail beside the list, under its session's header, the reply box under it (#2728)
    await expect(page.getByTestId('inbox-right').getByTestId(`mail-bubble-${QUESTION}`)).toBeVisible()
    const box = page.getByTestId('inbox-right').getByLabel('Your reply')
    // Neither choice: words of the person's own, sent with Enter
    await box.fill('Both, in one line each')
    await box.press('Enter')
    // Answered: its row leaves the list
    await expect(page.getByTestId(`mail-waiting-${QUESTION}`)).toHaveCount(0)

    const { result } = await hostCall(port, 'mail.read', { id: QUESTION })
    const view = result as { mail: { needsReply: boolean; answered: boolean }; replies: { body: string; replyTo: string | null; sender: { kind: string }; choice: { n: number } | null }[] }
    expect(view.replies).toMatchObject([{ body: 'Both, in one line each', replyTo: QUESTION, sender: { kind: 'person' } }])
    // Words of the person's own on mail with choices: an answer in words, which picks none (docs/plans/mail-kinds.md §5)
    expect(view.replies[0]?.choice).toBeNull()
    expect(view.mail).toMatchObject({ needsReply: false, answered: true })
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    ws.cleanup()
  }
})
