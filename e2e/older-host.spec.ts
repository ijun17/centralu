import { expect, test } from '@playwright/test'
import { HelloServer, NormalizedEvent, RpcMethods, type RpcMethodName } from '@cc/protocol'
import { withoutDefaultedFields } from '../packages/protocol/src/test-helpers.js'
import { sessionAddress } from '../packages/agent-host/src/kernel/address.js'
import { RECOVERY_RELAY_PORT, Relay, freePort, hostCall, seedSession, startHost, withStore, workspace, type RealHost } from './fixtures/real-host.js'

/**
 * A window on an older host (#280). Under the keeper a window of one build can stay attached to a
 * host of an older one until the person switches, and the beta.9 window on a beta.7 host crashed:
 * the session list had no `backgroundTasks` (#305), the UI never ran results through the schema,
 * and the field's `.default([])` never applied ("undefined is not an object (evaluating
 * 'e.filter')").
 *
 * The real UI and a real host, with every frame the host sends rewritten on the way to the page as
 * a host from before every defaulted field would have sent it: each field whose schema carries a
 * `.default()` is taken out of every RPC result, every event and the handshake. A field the
 * protocol adds later always has a default (protocol.md §4), so this stands in for any older host.
 * Runs in the `recovery` project, whose UI is built against the relay on 5178.
 */

const PROJECT = 'p-older'
const SESSION = 's-older'

test('a window on an older host draws its sessions and a conversation without crashing', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'older' })
    seedSession(store, PROJECT, SESSION, 'alpha')
    // A mail to the person that needs a reply, from that session: its marks are fields with defaults, which an older host is taken not to send
    const at = Date.now() - 5_000
    store.mailbox.messages.insert(
      {
        id: 'hub-aaaaaaaa.m_01ARZ3NDEKTSV4RRFFQ69G5F02', sender: sessionAddress('hub-aaaaaaaa', SESSION), senderProject: PROJECT, kind: 'message', body: 'Which branch?',
        needsReply: true, replyTo: null, causeId: null, depth: 0, urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, origin: 'mail', legacyThread: null, createdAt: at,
      },
      [{ recipient: 'person', dueAt: at }],
    )
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  const stripped = new Set<string>()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.routeWebSocket(new RegExp(`:${RECOVERY_RELAY_PORT}/?$`), (route) => {
    const server = route.connectToServer()
    const methods = new Map<string, RpcMethodName>()
    route.onMessage((m) => {
      const f = JSON.parse(String(m)) as { kind?: string; id?: string; method?: string }
      if (f.kind === 'rpc' && f.id && f.method && f.method in RpcMethods) methods.set(f.id, f.method as RpcMethodName)
      server.send(m)
    })
    server.onMessage((m) => {
      const f = JSON.parse(String(m)) as { kind?: string; id?: string; ok?: boolean; result?: unknown; event?: unknown }
      const before = JSON.stringify(f)
      let older: unknown = f
      if (f.kind === 'hello_ok') older = withoutDefaultedFields(HelloServer, f)
      if (f.kind === 'event') older = { ...f, event: withoutDefaultedFields(NormalizedEvent, f.event) }
      const method = f.kind === 'res' && f.ok && f.id ? methods.get(f.id) : undefined
      if (method) older = { ...f, result: withoutDefaultedFields(RpcMethods[method].result, f.result) }
      const after = JSON.stringify(older)
      if (after !== before) stripped.add(method ?? String(f.kind))
      route.send(after)
    })
  })

  let host!: RealHost
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    const row = page.getByTestId(`session-row-${SESSION}`)
    await expect(row).toContainText('alpha')
    // The list really arrived in the older shape — otherwise this test proves nothing
    expect(stripped).toContain('sessions.list')

    await row.click()
    await expect(page.getByTestId('session-view')).toBeVisible()
    /*
     * An event in the older shape too, about a session the screen holds. Only that it is survived
     * is checked: taking out a default that was there from the start can change what the event
     * means (`session_title` without `auto: false` reads as an automatic title, which does not
     * replace a name the person gave), and that is the stand-in's doing, not a defect.
     */
    await hostCall(port, 'sessions.rename', { sessionId: SESSION, name: 'beta' })
    await expect.poll(() => stripped.has('event')).toBe(true)

    // The mailbox in the older shape: the mail waits on the person, with none of its marks, and the Inbox draws its row without crashing
    await page.getByTestId('counter').click()
    expect(stripped).toContain('mail.inbox')
    await expect(page.locator('[data-testid^="mail-waiting-text-"]')).toHaveText('Which branch?')
    // `needsReply` is a default too: under All mail the mail says no state of its own
    await page.getByTestId('inbox-everything-toggle').click()
    await expect(page.locator('[data-testid^="mail-state-"]').first()).toHaveText('')

    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    ws.cleanup()
  }
})

/*
 * A host from before `agents.handoff` (R4): it answers the window's one call as unknown, and the window hands off step by step,
 * as it did before, from the note the host builds. The relay stands in for that host by answering the one call itself.
 */
test('a window on a host without agents.handoff hands off step by step', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'older' })
    seedSession(store, PROJECT, SESSION, 'alpha')
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  const asked: string[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.routeWebSocket(new RegExp(`:${RECOVERY_RELAY_PORT}/?$`), (route) => {
    const server = route.connectToServer()
    route.onMessage((m) => {
      const f = JSON.parse(String(m)) as { kind?: string; id?: string; method?: string }
      if (f.kind === 'rpc' && f.method) asked.push(f.method)
      if (f.kind === 'rpc' && f.method === 'agents.handoff') {
        const message = 'Unknown method: agents.handoff. This Centralu host does not have it; the window may be from another build.'
        route.send(JSON.stringify({ kind: 'res', id: f.id, ok: false, error: { code: 'internal', message, retryable: false } }))
        return
      }
      server.send(m)
    })
    server.onMessage((m) => route.send(m))
  })

  let host!: RealHost
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await expect(page.getByTestId(`session-row-${SESSION}`)).toContainText('alpha')
    await page.getByTestId(`session-menu-${SESSION}`).click()
    await page.getByTestId(`handoff-session-${SESSION}`).click()
    await page.getByTestId('handoff-delete-toggle').locator('input').uncheck()
    await page.getByTestId('confirm-handoff-yes').click()

    // The one call first; on its unknown-method answer, the steps: the note from the host, then the successor's start
    await expect.poll(() => asked.filter((m) => m === 'agents.handoff' || m === 'agents.exportHandoffRecord' || m === 'agents.createSession')).toEqual([
      'agents.handoff', 'agents.exportHandoffRecord', 'agents.createSession',
    ])
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    ws.cleanup()
  }
})

/*
 * A host from before `fs.exists`: the window cannot ask whether a path a reply names is a file, so it links the path as
 * every window did before the check, rather than leaving every path in the conversation as plain code.
 */
test('a window on a host without fs.exists links the paths a reply names, as before', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'older' })
    seedSession(store, PROJECT, SESSION, 'alpha')
    store.messages.appendMessages([{ sessionId: SESSION, seq: 1, role: 'assistant', kind: 'text', payload: { text: 'It is in `src/ghost.ts`.' }, ts: Date.now() }])
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  const asked: string[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.routeWebSocket(new RegExp(`:${RECOVERY_RELAY_PORT}/?$`), (route) => {
    const server = route.connectToServer()
    route.onMessage((m) => {
      const f = JSON.parse(String(m)) as { kind?: string; id?: string; method?: string }
      if (f.kind === 'rpc' && f.method === 'fs.exists') {
        asked.push(f.method)
        const message = 'Unknown method: fs.exists. This Centralu host does not have it; the window may be from another build.'
        route.send(JSON.stringify({ kind: 'res', id: f.id, ok: false, error: { code: 'internal', message, retryable: false } }))
        return
      }
      server.send(m)
    })
    server.onMessage((m) => route.send(m))
  })

  let host!: RealHost
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await page.getByTestId(`session-row-${SESSION}`).click()
    await expect(page.getByTestId('file-link')).toHaveText('src/ghost.ts')
    expect(asked).toEqual(['fs.exists'])
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    ws.cleanup()
  }
})
