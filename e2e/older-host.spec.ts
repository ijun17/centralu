import { expect, test } from '@playwright/test'
import { HelloServer, NormalizedEvent, RpcMethods, type RpcMethodName } from '@cc/protocol'
import { withoutDefaultedFields } from '../packages/protocol/src/test-helpers.js'
import { sessionAddress } from '../packages/agent-host/src/kernel/address.js'
import { RECOVERY_RELAY_PORT, Relay, freePort, hostCall, seedSession, startHost, withStore, workspace, type RealHost } from './fixtures/real-host.js'

const PROJECT = 'p-older'
const SESSION = 's-older'
const FAILED = 's-failed'

test('a window on an older host draws its sessions and a conversation without crashing', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'older' })
    seedSession(store, PROJECT, SESSION, 'alpha')
    seedSession(store, PROJECT, FAILED, 'gamma')
    store.sessions.upsertSession({ ...store.sessions.listSessions().find((s) => s.id === FAILED)!, state: 'error' })
    store.messages.appendMessages([{ sessionId: FAILED, seq: 1, role: 'system', kind: 'marker', payload: { type: 'error', error: { code: 'internal', message: 'boom', retryable: false } }, ts: Date.now() }])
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
      if (f.kind === 'hello_ok') older = { ...(withoutDefaultedFields(HelloServer, f) as object), miniappNames: undefined, takesSecrets: undefined, takesSignInKey: undefined }
      if (f.kind === 'event') older = { ...f, event: withoutDefaultedFields(NormalizedEvent, f.event) }
      const method = f.kind === 'res' && f.ok && f.id ? methods.get(f.id) : undefined
      if (method) older = { ...f, result: withoutDefaultedFields(RpcMethods[method].result, f.result) }
      const after = JSON.stringify(older, (key, value: unknown) => (key === 'lastError' || key === 'chainFirst' ? undefined : value))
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
    expect(stripped).toContain('sessions.list')

    await row.click()
    await expect(page.getByTestId('session-view')).toBeVisible()
    await hostCall(port, 'sessions.rename', { sessionId: SESSION, name: 'beta' })
    await expect.poll(() => stripped.has('event')).toBe(true)

    await page.getByTestId('counter').click()
    expect(stripped).toContain('mail.inbox')
    await expect(page.locator('[data-testid^="mail-waiting-text-hub-"]')).toHaveText('Which branch?')
    await expect(page.getByTestId(`mail-waiting-text-${FAILED}`)).toHaveText('gamma stopped with an error')
    await page.getByTestId('inbox-everything-toggle').click()
    await expect(page.locator('[data-testid^="mail-state-"]').first()).toHaveText('')
    await expect(page.locator('[data-testid^="mail-subject-"]')).toHaveText('Which branch?')

    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})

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

    await expect.poll(() => asked.filter((m) => m === 'agents.handoff' || m === 'agents.exportHandoffRecord' || m === 'agents.createSession')).toEqual([
      'agents.handoff', 'agents.exportHandoffRecord', 'agents.createSession',
    ])
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})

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
    await ws.cleanup()
  }
})

test('a window on a host that ignores the role on messages.load pins no question and shows no error (#2792)', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'older' })
    seedSession(store, PROJECT, SESSION, 'alpha')
    store.messages.appendMessages([
      { sessionId: SESSION, seq: 1, role: 'user', kind: 'text', payload: { text: 'Fix the build' }, ts: Date.now() },
      ...Array.from({ length: 150 }, (_, i) => ({
        sessionId: SESSION, seq: i + 2, role: 'assistant' as const, kind: 'text' as const, payload: { text: `step ${i + 1}` }, ts: Date.now(),
      })),
    ])
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  const roles: unknown[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.routeWebSocket(new RegExp(`:${RECOVERY_RELAY_PORT}/?$`), (route) => {
    const server = route.connectToServer()
    route.onMessage((m) => {
      const f = JSON.parse(String(m)) as { kind?: string; method?: string; params?: { role?: unknown } }
      if (f.kind === 'rpc' && f.method === 'messages.load' && f.params && 'role' in f.params) {
        roles.push(f.params.role)
        delete f.params.role
        server.send(JSON.stringify(f))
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
    await expect(page.getByTestId('msg-assistant').last()).toHaveText('step 150')
    await expect.poll(() => roles).toEqual(['user'])
    await expect(page.getByTestId('sticky-user')).toHaveCount(0)
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})

for (const older of [true, false]) {
  test(`after a drop, a window finds out which of its messages ${older ? 'an older host' : 'the host'} has, and keeps the words of the other (#3309)`, async ({ page }) => {
    test.setTimeout(60_000)
    const ws = workspace()
    withStore(ws.db, (store) => {
      store.projects.addProject({ id: PROJECT, path: ws.project, name: 'older' })
      seedSession(store, PROJECT, SESSION, 'alpha')
    })
    const port = await freePort()
    const relay = new Relay(() => port)
    const sent: { text: string; id: string }[] = []
    const asked: string[] = []
    const loads = new Set<string>()
    const arrived = () => ({ sessionId: SESSION, seq: 1, role: 'user', kind: 'text', payload: { text: 'Got through', inputId: older ? 'made-by-the-host' : sent[0]?.id }, ts: Date.now() })

    await page.routeWebSocket(new RegExp(`:${RECOVERY_RELAY_PORT}/?$`), (route) => {
      const server = route.connectToServer()
      route.onMessage((m) => {
        const f = JSON.parse(String(m)) as { kind?: string; id?: string; method?: string; params?: { text: string; id: string } }
        if (f.kind === 'rpc' && f.method === 'agents.send' && f.params) return void sent.push(f.params)
        if (f.kind === 'rpc' && f.method === 'messages.load' && f.id) loads.add(f.id)
        if (f.kind === 'rpc' && f.method === 'agents.sent') {
          asked.push(f.method)
          if (older) {
            const message = 'Unknown method: agents.sent. This Centralu host does not have it; the window may be from another build.'
            return route.send(JSON.stringify({ kind: 'res', id: f.id, ok: false, error: { code: 'internal', message, retryable: false } }))
          }
        }
        server.send(m)
      })
      server.onMessage((m) => {
        const f = JSON.parse(String(m)) as { kind?: string; id?: string; ok?: boolean; result?: unknown }
        const page = f.kind === 'res' && f.ok && f.id && loads.has(f.id) && sent.length > 0
        route.send(page ? JSON.stringify({ ...f, result: [arrived()] }) : m)
      })
    })

    let host!: RealHost
    try {
      host = await startHost(ws, port)
      await relay.listen(RECOVERY_RELAY_PORT)
      await page.goto('/')
      await page.getByTestId(`session-row-${SESSION}`).click()
      const composer = page.getByTestId('prompt-input')
      for (const text of ['Got through', 'Got lost']) {
        await composer.fill(text)
        await composer.press('Enter')
      }
      await expect.poll(() => sent.map((s) => s.text)).toEqual(['Got through', 'Got lost'])
      relay.drop()

      await expect(composer).toHaveValue('Got lost')
      await expect(page.getByTestId('msg-user')).toContainText(['Got through'])
      await expect.poll(() => asked.length).toBeGreaterThan(0)
      await expect(page.getByTestId('app-crashed')).toHaveCount(0)
    } finally {
      await relay.close()
      if (host) await host.kill('SIGTERM')
      await ws.cleanup()
    }
  })
}
