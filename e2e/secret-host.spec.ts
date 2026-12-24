import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { sessionAddress } from '../packages/agent-host/src/kernel/address.js'
import { hubSelfId } from '../packages/agent-host/src/links/self-id.js'
import { RECOVERY_RELAY_PORT, Relay, freePort, seedSession, startHost, withStore, workspace, type RealHost, type Workspace } from './fixtures/real-host.js'
import { openRow, pasteAs } from './fixtures/secret-row.js'

const MARKER = 'marker-value-3014'
const KEY = `-----BEGIN KEY-----\r\n  ${MARKER}\r\n-----END KEY-----\r\n`

function holding(dir: string, text: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((f) => readFileSync(f).includes(text))
}

async function onHost(work: (ws: Workspace) => Promise<void>, before: (ws: Workspace) => void = () => {}): Promise<void> {
  const ws = workspace()
  before(ws)
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: 'p-secret', path: ws.project, name: 'alpha', trusted: true })
    seedSession(store, 'p-secret', 's-secret', 'alpha')
    const at = Date.now() - 5_000
    store.mailbox.messages.insert(
      {
        id: 'hub-aaaaaaaa.m_01ARZ3NDEKTSV4RRFFQ69G5F02', sender: sessionAddress(hubSelfId(store), 's-secret'), senderProject: 'p-secret', kind: 'message', body: 'May I publish?',
        needsReply: true, replyTo: null, causeId: null, depth: 0, urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, origin: 'mail', legacyThread: null, createdAt: at,
      },
      [{ recipient: 'person', dueAt: at }],
    )
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  let host!: RealHost
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await work(ws)
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
}

async function sendWithSecret(page: Page, value: string): Promise<void> {
  await page.goto('/')
  await page.getByTestId('counter').click()
  await page.locator('[data-testid^="mail-waiting-hub-"]').click()
  const pane = page.getByTestId('inbox-right')
  await openRow(page)
  await page.keyboard.type('DEPLOY_KEY')
  await pasteAs(page, value)
  await page.getByTestId('secret-add').click()
  await pane.getByTestId('mail-reply').fill('Use this')
  await pane.getByTestId('mail-reply').press('Enter')
}

test('On a real host the file holds the pasted bytes, and the value is nowhere else in its data folder (#3014)', async ({ page }) => {
  test.setTimeout(60_000)
  await onHost(async (ws) => {
    await sendWithSecret(page, KEY)
    await expect(page.locator('[data-testid^="mail-waiting-hub-"]')).toHaveCount(0)
    const data = join(ws.dir, 'data')
    const [file, ...more] = holding(data, MARKER)
    expect(more).toEqual([])
    expect(readFileSync(file!, 'utf8')).toBe(KEY)
    expect(file).toMatch(/[\\/]secrets[\\/][0-9a-f]{32}$/)
    expect(holding(data, file!.slice(-32)).length).toBeGreaterThan(0)
  })
})

test('A host that was off when a secret came due deletes its file as it starts, and keeps a younger one (#3014)', async () => {
  const at = (ws: Workspace, name: string) => join(ws.dir, 'data', 'secrets', name.repeat(32))
  await onHost(async (ws) => {
    await expect.poll(() => existsSync(at(ws, 'a'))).toBe(false)
    expect(readFileSync(at(ws, 'b'), 'utf8')).toBe(MARKER)
  }, (ws) => {
    mkdirSync(join(ws.dir, 'data', 'secrets'))
    for (const [name, hours] of [['a', 24], ['b', 23]] as const) {
      writeFileSync(at(ws, name), MARKER)
      const written = new Date(Date.now() - hours * 3_600_000)
      utimesSync(at(ws, name), written, written)
    }
  })
})

test('A host that does not know secrets is sent neither the value nor the reply, and the draft stays (#3014)', async ({ page }) => {
  test.setTimeout(60_000)
  const sent: string[] = []
  await page.routeWebSocket(new RegExp(`:${RECOVERY_RELAY_PORT}/?$`), (route) => {
    const server = route.connectToServer()
    route.onMessage((m) => {
      sent.push(String(m))
      server.send(m)
    })
    server.onMessage((m) => route.send(String(m).replace('"takesSecrets":true', '"older":true')))
  })
  await onHost(async (ws) => {
    await sendWithSecret(page, KEY)
    await expect(page.getByTestId('toast')).toContainText('This Centralu host is older than the window and cannot take a secret. Update it, then send again. Nothing was sent.')
    const pane = page.getByTestId('inbox-right')
    await expect(pane.getByTestId('secret-mark')).toContainText('DEPLOY_KEY')
    await expect(pane.getByTestId('mail-reply')).toHaveValue('Use this')
    expect(sent.join('\n')).toContain('mail.inbox')
    expect(sent.join('\n')).not.toMatch(/marker-value|secrets\.save|mail\.answer/)
    expect(holding(join(ws.dir, 'data'), MARKER)).toEqual([])
  })
})
