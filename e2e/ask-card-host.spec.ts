import { expect, test } from '@playwright/test'
import { PERSON, sessionAddress } from '../packages/agent-host/src/kernel/address.js'
import { hubSelfId } from '../packages/agent-host/src/links/self-id.js'
import { RECOVERY_RELAY_PORT, Relay, freePort, hostCall, seedSession, startHost, withStore, workspace, type RealHost } from './fixtures/real-host.js'

const PROJECT = 'p-ask'
const SESSION = 's-ask'
const QUESTION = 'hub-aaaaaaaa.m_01ARZ3NDEKTSV4RRFFQ69G5F02'

test('a written answer in the reply box reaches the session as the answer to that question (#2327)', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    const asker = sessionAddress(hubSelfId(store), SESSION)
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'ask', trusted: true })
    seedSession(store, PROJECT, SESSION, 'alpha')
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
    await expect(page.getByTestId('inbox-right').getByTestId(`mail-bubble-${QUESTION}`)).toBeVisible()
    await page.getByTestId(`mail-ask-choices-${QUESTION}-own`).click()
    const box = page.getByTestId('inbox-right').getByLabel('Your reply')
    await box.fill('Both, in one line each')
    await box.press('Enter')
    await expect(page.getByTestId(`mail-waiting-${QUESTION}`)).toHaveCount(0)

    const { result } = await hostCall(port, 'mail.read', { id: QUESTION })
    const view = result as { mail: { needsReply: boolean; answered: boolean }; replies: { body: string; replyTo: string | null; sender: { kind: string }; choice: { n: number } | null }[] }
    expect(view.replies).toMatchObject([{ body: 'Both, in one line each', replyTo: QUESTION, sender: { kind: 'person' } }])
    expect(view.replies[0]?.choice).toBeNull()
    expect(view.mail).toMatchObject({ needsReply: false, answered: true })
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})
