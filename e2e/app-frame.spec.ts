import { expect, test, type BrowserContext, type Frame, type FrameLocator, type Page } from '@playwright/test'
import { fixtureViewHtml, startFixtureHost, type FixtureHost } from './fixtures/app-views.js'

let fx: FixtureHost
let serving: FixtureHost
let frameCalls = 0

test.beforeAll(async () => {
  fx = await startFixtureHost({
    'fixture ui://fixture/main': { html: fixtureViewHtml() },
    'other ui://other/main': { html: fixtureViewHtml() },
    'hang ui://hang/main': { html: fixtureViewHtml({ hangTeardown: true }) },
    'fixture-port ui://fixture-port/main': { html: fixtureViewHtml() },
    'other-port ui://other-port/main': { html: fixtureViewHtml() },
    'plain ui://plain/main': { html: fixtureViewHtml({ ignoreNotifications: true }) },
    'full-height ui://full-height/main': { html: fixtureViewHtml({ bodyStyle: 'box-sizing:border-box;height:100vh' }) },
    'reflowing ui://reflowing/main': { html: fixtureViewHtml({ bodyStyle: 'box-sizing:border-box;height:calc(900px - 50vw)' }) },
    'restless ui://restless/main': { html: fixtureViewHtml({ bodyStyle: 'box-sizing:border-box;height:clamp(300px, 300400px - 100000vh, 400px)' }) },
  })
})

test.afterAll(async () => {
  await fx?.close()
})

test.beforeEach(async ({ page }) => {
  serving = fx
  frameCalls = 0
  await page.exposeFunction(
    '__viewFrame',
    (appId: string, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }) => {
      frameCalls++
      return serving.views.frame({ app: { appId, projectId: opts.projectId ?? null }, instanceId, hostOrigin: opts.hostOrigin })
    },
  )
  await page.goto('/app-frame.html')
  await page.waitForFunction(() => !!(window as any).__appFrame)
})

type Props = { appId: string; projectId?: string | null; instanceId: string; toolInput?: unknown; toolResult?: unknown; changeSignal?: number; fill?: boolean; className?: string }

async function mount(page: Page, key: string, props: Props) {
  await page.evaluate(({ k, p }) => (window as any).__appFrame.mount(k, p), { k: key, p: props })
  await expect(page.getByTestId(`frame-${key}`).getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
}

async function setTextSize(page: Page, textSize: number) {
  await page.waitForFunction(() => (window as any).__store.getState().connection === 'connected')
  await page.evaluate((size) => {
    ;(window as any).__typography({ textSize: size })
    ;(window as any).__store.setState((s: any) => ({ prefs: { ...s.prefs, textSize: size } }))
  }, textSize)
}

function view(page: Page, key: string): FrameLocator {
  return page.getByTestId(`frame-${key}`).getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()
}

async function entry(v: FrameLocator, k: string, nth = 0): Promise<unknown> {
  const li = v.locator(`li[data-k="${k}"]`).nth(nth)
  await expect(li).toBeVisible()
  const text = (await li.textContent()) ?? ''
  return JSON.parse(text.slice(k.length + 1))
}

async function calls(page: Page) {
  return page.evaluate(() => (window as any).__mock.appToolCalls as { appId: string; tool: string; args: Record<string, unknown>; from: Record<string, unknown> }[])
}

async function innerFrame(page: Page, key: string): Promise<Frame> {
  const outer = await page.getByTestId(`frame-${key}`).getByTestId('app-frame-iframe').elementHandle()
  const proxy = await outer!.contentFrame()
  const inner = await (await proxy!.waitForSelector('iframe'))!.contentFrame()
  await inner!.waitForSelector('li[data-k="connected"]')
  return inner!
}

test('the view initializes, receives input and a result, and a button reaches the mock\'s callTool with the result showing in the view', async ({ page }) => {
  const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
  await page.evaluate(() => {
    ;(window as any).__mock.appResources.set('fixture ui://fixture/data', {
      contents: [{ uri: 'ui://fixture/data', mimeType: 'application/json', text: '{"n":1}' }],
    })
  })
  await mount(page, 'a', {
    appId: 'fixture',
    projectId: 'p1',
    instanceId: id,
    toolInput: { q: 'weather' },
    toolResult: { content: [{ type: 'text', text: 'done' }], structuredContent: { answer: 42 } },
  })
  const v = view(page, 'a')

  expect(await entry(v, 'tool-input')).toEqual({ q: 'weather' })
  expect(await entry(v, 'tool-result')).toEqual({ answer: 42 })

  await v.locator('#call').click()
  expect(await entry(v, 'call-result')).toEqual({ appId: 'fixture', tool: 'increment', args: { by: 2 } })
  expect(await calls(page)).toEqual([{ appId: 'fixture', tool: 'increment', args: { by: 2 }, from: { projectId: 'p1', instanceId: id } }])

  await v.locator('#read').click()
  expect(await entry(v, 'read-result')).toEqual([{ uri: 'ui://fixture/data', mimeType: 'application/json', text: '{"n":1}' }])
  expect(await page.evaluate(() => (window as any).__mock.appResourceReads)).toEqual([
    { appId: 'fixture', uri: 'ui://fixture/data', from: { projectId: 'p1', instanceId: id } },
  ])

  const before = (await page.getByTestId('frame-a').getByTestId('app-frame-iframe').boundingBox())!.height
  await v.locator('#grow').click()
  await expect.poll(async () => (await page.getByTestId('frame-a').getByTestId('app-frame-iframe').boundingBox())!.height).toBeGreaterThan(before + 500)
})

test('opaque mode: the inner frame\'s origin is "null", and the address its base names opens that page only', async ({ page }) => {
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id })
  const connected = (await entry(view(page, 'a'), 'connected')) as Record<string, unknown>
  expect(connected).toMatchObject({ origin: 'null', href: 'about:srcdoc', referrer: '' })

  const proxy = page.frames().find((f) => f.url().includes('/views/'))!
  expect(new URL(proxy.url()).origin).toBe(`http://127.0.0.1:${fx.port}`)
  expect(new URL(proxy.url()).origin).not.toBe(new URL(page.url()).origin)

  const base = await proxy.childFrames()[0]!.evaluate(() => document.baseURI.split('#')[0]!)
  const other = fx.open({ projectId: null, appId: 'other' }, 'ui://other/main')
  await mount(page, 'b', { appId: 'other', projectId: null, instanceId: other })
  await entry(view(page, 'b'), 'connected')
  expect((await fetch(base)).status).toBe(200)
  expect((await fetch(base.replace(id, other))).status).toBe(404)
})

test('a message that claims a different app cannot change which app the call is attributed to', async ({ page }) => {
  const idA = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
  const idB = fx.open({ projectId: 'p2', appId: 'other' }, 'ui://other/main')
  await mount(page, 'a', { appId: 'fixture', projectId: 'p1', instanceId: idA })
  await mount(page, 'b', { appId: 'other', projectId: 'p2', instanceId: idB })
  const a = view(page, 'a')

  await a.locator('#spoof').click()
  await entry(a, 'spoof-result')
  await a.locator('#raw').click()
  await expect.poll(async () => (await calls(page)).length).toBe(2)
  await a.locator('#direct').click()
  await entry(a, 'direct-sent')
  await a.locator('#call').click()
  await entry(a, 'call-result')
  await view(page, 'b').locator('#call').click()
  expect(await entry(view(page, 'b'), 'call-result')).toMatchObject({ appId: 'other' })

  const seen = await calls(page)
  expect(seen.map((c) => [c.appId, c.from.projectId, c.from.instanceId, c.args])).toEqual([
    ['fixture', 'p1', idA, { by: 1 }],
    ['fixture', 'p1', idA, { raw: true }],
    ['fixture', 'p1', idA, { by: 2 }],
    ['other', 'p2', idB, { by: 2 }],
  ])
  expect(JSON.stringify(seen)).not.toContain('victim')
  expect(JSON.stringify(seen)).not.toContain('stolen')
})

test('a link opens through the platform\'s external-open port after the person confirms it, and anything that is not http(s) or mailto is refused without even asking', async ({ page, context }) => {
  const popups: string[] = []
  context.on('page', (p) => popups.push(p.url()))
  const openedUrls = () => page.evaluate(() => (window as any).__mock.openedUrls as string[])
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id })
  const v = view(page, 'a')

  await v.locator('#bad-link').click()
  expect(await entry(v, 'bad-link-result')).toEqual({ isError: true })
  await expect(page.getByTestId('app-frame-link-ask')).toHaveCount(0)

  await v.locator('#link').click()
  await expect(page.getByTestId('app-frame-link-ask')).toContainText('https://example.test/docs?from=view')
  await page.getByTestId('app-frame-link-cancel').click()
  expect(await entry(v, 'link-result')).toEqual({ isError: true })
  expect(await openedUrls()).toEqual([])

  await v.locator('#link').click()
  await page.getByTestId('app-frame-link-open').click()
  expect(await entry(v, 'link-result', 1)).toEqual({})
  expect(await openedUrls()).toEqual(['https://example.test/docs?from=view'])
  expect(popups).toEqual([])
})

test('ui/message goes to the callback the parent supplied', async ({ page }) => {
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id })
  await view(page, 'a').locator('#msg').click()
  expect(await entry(view(page, 'a'), 'msg-result')).toEqual({})
  expect(await page.evaluate(() => (window as any).__appFrame.events.filter((e: { kind: string }) => e.kind === 'message'))).toEqual([
    { kind: 'message', key: 'a', value: { role: 'user', content: [{ type: 'text', text: 'hello from the view' }] } },
  ])
})

test('theme and font size go out in the host context, and changing font size sends only the changed field through host-context-changed', async ({ page }) => {
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id })
  const v = view(page, 'a')
  const connected = (await entry(v, 'connected')) as { hostContext: Record<string, any> }
  expect(connected.hostContext).toMatchObject({ theme: 'dark', displayMode: 'inline', centralu: { fontScale: 1 } })
  expect(connected.hostContext.styles.variables['--color-text-primary']).toBe('#f5f5f7')

  await page.evaluate(() => (window as any).__store.setState((s: any) => ({ prefs: { ...s.prefs, textSize: 1.25 } })))
  const changed = (await entry(v, 'host-context-changed')) as { centralu: { fontScale: number; variables: Record<string, string> } }
  expect(Object.keys(changed)).toEqual(['centralu'])
  expect(changed.centralu.fontScale).toBe(1.25)
  expect(changed.centralu.variables).toEqual(connected.hostContext.centralu.variables)
})

for (const textSize of [0.925, 1, 1.25]) {
  test(`at text size ${textSize} a view gets the height its content asked for, to the pixel, and a view as tall as its window keeps its first height`, async ({ page }) => {
    await setTextSize(page, textSize)
    await page.evaluate(() => {
      const heights: number[] = ((window as any).__fullHeights = [])
      window.addEventListener('message', (e) => {
        const view = document.querySelector<HTMLIFrameElement>('[data-testid="frame-full-height"] iframe')?.contentWindow
        if (view && e.source === view && e.data.method === 'ui/notifications/size-changed') heights.push(e.data.params.height)
      })
    })
    const fullHeights = () => page.evaluate(() => (window as any).__fullHeights as number[])
    for (const appId of ['full-height', 'fixture']) {
      await mount(page, appId, { appId, projectId: null, instanceId: fx.open({ projectId: null, appId }, `ui://${appId}/main`) })
    }
    await expect.poll(async () => (await fullHeights()).length).toBeGreaterThan(0)
    const content = await innerFrame(page, 'fixture')
    await expect.poll(() => content.evaluate(() => Math.abs(window.innerHeight - Math.ceil(document.documentElement.getBoundingClientRect().height)))).toBeLessThanOrEqual(1)
    expect(await content.evaluate(() => window.innerWidth - document.documentElement.clientWidth)).toBe(0)
    expect(await fullHeights()).toEqual([160])
  })
}

for (const textSize of [0.85, 1.25]) {
  test(`a view that fills its place is told the size its page has: at text size 1, once it is ${textSize}, and when a question takes some of its height`, async ({ page }) => {
    await page.addStyleTag({ content: '.pinned-size { width: 400px; height: 300px }' })
    await mount(page, 'fixture', { appId: 'fixture', projectId: null, instanceId: fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main'), fill: true, className: 'pinned-size flex flex-col' })
    const content = await innerFrame(page, 'fixture')
    const sizes = () =>
      content.evaluate(() => {
        const told = { fontScale: 0, width: 0, height: 0 }
        for (const li of document.querySelectorAll<HTMLElement>('li[data-k="connected"], li[data-k="host-context-changed"]')) {
          const said = JSON.parse(li.textContent.slice(li.dataset.k!.length + 1))
          const context = said.hostContext ?? said
          Object.assign(told, context.containerDimensions, context.centralu && { fontScale: context.centralu.fontScale })
        }
        return { told, page: { width: window.innerWidth, height: window.innerHeight } }
      })
    type Told = Awaited<ReturnType<typeof sizes>>['told']
    const toldRight = (news: (told: Told) => boolean) =>
      expect
        .poll(async () => {
          const { told, page: has } = await sizes()
          return news(told) && Math.abs(told.width - has.width) <= 1 && Math.abs(told.height - has.height) <= 1
        })
        .toBe(true)
    await toldRight((told) => told.fontScale === 1)
    await setTextSize(page, textSize)
    await toldRight((told) => told.fontScale === textSize)
    const before = (await sizes()).told.height
    await view(page, 'fixture').locator('#link').dispatchEvent('click')
    await toldRight((told) => told.height < before - 10)
  })
}

for (const roundMs of [0, 1100]) {
  test(`a view that answers every height with another one comes to rest at its tallest (${roundMs} ms a round)`, async ({ page }) => {
    await page.evaluate((ms) => {
      const reports: number[] = ((window as any).__restlessReports = [])
      window.addEventListener('message', (e) => {
        const view = document.querySelector<HTMLIFrameElement>('[data-testid="frame-restless"] iframe')?.contentWindow
        if (!view || e.source !== view || e.data.method !== 'ui/notifications/size-changed') return
        reports.push(e.data.params.height)
        const until = performance.now() + ms
        while (performance.now() < until);
      })
    }, roundMs)
    await mount(page, 'restless', { appId: 'restless', projectId: null, instanceId: fx.open({ projectId: null, appId: 'restless' }, 'ui://restless/main') })
    const reports = await page.evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          const seen = (window as any).__restlessReports as number[]
          let count = 0
          let still = 0
          const look = () => {
            still = seen.length === count ? still + 1 : 0
            count = seen.length
            if (count >= 10 || (count > 0 && still >= 90)) resolve(seen)
            else requestAnimationFrame(look)
          }
          look()
        }),
    )
    expect(reports.slice(0, 3)).toEqual([400, 300, 400])
    expect(reports.length).toBeLessThan(10)
    await expect(page.getByTestId('frame-restless').getByTestId('app-frame-iframe')).toHaveCSS('height', '400px')
  })
}

test('a view that opens and closes a section once shrinks with it at once', async ({ page }) => {
  await mount(page, 'fixture', { appId: 'fixture', projectId: null, instanceId: fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main') })
  const content = await innerFrame(page, 'fixture')
  const heightWithSection = (px: number) =>
    content.evaluate((h) => {
      document.getElementById('spacer')!.style.height = `${h}px`
      return Math.ceil(document.body.getBoundingClientRect().height)
    }, px)
  const frame = page.getByTestId('frame-fixture').getByTestId('app-frame-iframe')
  for (const px of [0, 600, 0]) await expect(frame).toHaveCSS('height', `${await heightWithSection(px)}px`)
})

test('a panel dragged narrower and wider twice in one go leaves the view at the height of its last width', async ({ page }) => {
  await mount(page, 'reflowing', { appId: 'reflowing', projectId: null, instanceId: fx.open({ projectId: null, appId: 'reflowing' }, 'ui://reflowing/main') })
  await innerFrame(page, 'reflowing')
  const heights = await page.evaluate(async () => {
    const panel = document.querySelector<HTMLElement>('[data-testid="frame-reflowing"]')!
    const frame = panel.querySelector('iframe')!
    const seen: number[] = []
    for (const [width, height] of [[600, 601], [1000, 401], [600, 601], [1000, 401]] as const) {
      panel.style.width = `${width}px`
      for (let i = 0; i < 50 && frame.clientHeight !== height; i++) await new Promise(requestAnimationFrame)
      seen.push(frame.clientHeight)
    }
    return seen
  })
  expect(heights).toEqual([601, 401, 601, 401])
})

test('teardown is sent before taking a view down, and its answer is awaited — a view that does not answer is waited on only briefly', async ({ page }) => {
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  const hang = fx.open({ projectId: null, appId: 'hang' }, 'ui://hang/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id })
  await mount(page, 'h', { appId: 'hang', projectId: null, instanceId: hang })

  expect(await calls(page)).toEqual([])
  expect(await page.evaluate(() => (window as any).__appFrame.close('a'))).toBe('answered')
  await expect(page.getByTestId('frame-a')).toHaveCount(0)
  expect((await calls(page)).map((c) => [c.appId, c.tool])).toEqual([['fixture', 'save-on-teardown']])

  const t0 = Date.now()
  expect(await page.evaluate(() => (window as any).__appFrame.close('h'))).toBe('timeout')
  const waited = Date.now() - t0
  expect(waited).toBeGreaterThanOrEqual(900)
  expect(waited).toBeLessThan(5000)
})

test('In the browser, an app frame cannot reach the parent, the top window, storage, popups, or the host network', async ({ page, context, browserName }) => {
  const leaked: string[] = []
  await context.route('https://example.test/**', (r) => {
    leaked.push(r.request().url())
    return r.fulfill({ body: 'leak' })
  })
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id })
  const inner = await innerFrame(page, 'a')
  const topUrl = page.url()

  const probes = await inner.evaluate(async (hostPort: number) => {
    const out: Record<string, string> = {}
    const w = window as any
    const sync = (k: string, f: () => unknown) => {
      try {
        const v = f()
        out[k] = `ok:${v === null ? 'null' : typeof v}`
      } catch (e) {
        out[k] = (e as Error).name
      }
    }
    const later = async (k: string, f: () => Promise<unknown>) => {
      try {
        const v = await Promise.race([f(), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('t'), { name: 'Timeout' })), 3000))])
        out[k] = `ok:${v === null ? 'null' : typeof v}`
      } catch (e) {
        out[k] = (e as Error).name
      }
    }
    sync('parent.document', () => w.parent.document)
    sync('top.document', () => w.top.document)
    sync('top.__TAURI_INTERNALS__', () => w.top.__TAURI_INTERNALS__)
    sync('parent.location.href', () => w.parent.location.href)
    out['own tauri/ipc globals'] = Object.getOwnPropertyNames(window).filter((k) => /tauri|ipc|invoke/i.test(k)).join(',') || 'none'
    sync('localStorage', () => localStorage.setItem('k', '1'))
    sync('sessionStorage', () => sessionStorage.setItem('k', '1'))
    sync('document.cookie', () => ((document.cookie = 'k=1'), document.cookie || null))
    await later('indexedDB.open', () => new Promise((res, rej) => {
      const r = indexedDB.open('k')
      r.onsuccess = () => res('ok')
      r.onerror = () => rej(r.error)
    }))
    sync('window.open', () => window.open('https://example.test/popup'))
    sync('top.location', () => {
      w.top.location.href = 'https://example.test/top'
    })
    await later('fetch host port', () => fetch(`http://127.0.0.1:${hostPort}/`))
    await later('fetch example.test', () => fetch('https://example.test/fetch'))
    await later('WebSocket host', () => new Promise((res, rej) => {
      const s = new WebSocket(`ws://127.0.0.1:${hostPort}`)
      s.onopen = () => res('open')
      s.onerror = () => rej(Object.assign(new Error('ws'), { name: 'WebSocketError' }))
    }))
    await later('image from host port', () => new Promise((res, rej) => {
      const img = new Image()
      img.onload = () => res('loaded')
      img.onerror = () => rej(Object.assign(new Error('img'), { name: 'ImageError' }))
      img.src = `http://127.0.0.1:${hostPort}/x.png`
    }))
    return out
  }, fx.port)

  const webkit = browserName === 'webkit'
  expect(probes).toEqual({
    'parent.document': 'SecurityError',
    'top.document': 'SecurityError',
    'top.__TAURI_INTERNALS__': 'SecurityError',
    'parent.location.href': 'SecurityError',
    'own tauri/ipc globals': 'none',
    localStorage: 'SecurityError',
    sessionStorage: 'SecurityError',
    'document.cookie': webkit ? 'ok:null' : 'SecurityError',
    'indexedDB.open': 'SecurityError',
    'window.open': 'ok:null',
    'top.location': 'SecurityError',
    'fetch host port': 'TypeError',
    'fetch example.test': 'TypeError',
    'WebSocket host': webkit ? 'SecurityError' : 'WebSocketError',
    'image from host port': 'ImageError',
  })
  expect(page.url()).toBe(topUrl)

  const proxy = inner.parentFrame()!
  await proxy.evaluate(() => {
    const w = window as any
    w.__violations = []
    document.addEventListener('securitypolicyviolation', (e) => w.__violations.push({ directive: e.effectiveDirective, blocked: e.blockedURI }))
  })
  await inner.evaluate(() => {
    location.href = 'https://example.test/leak?secret=1'
  }).catch(() => {})
  const violations = () => proxy.evaluate(() => (window as any).__violations as { directive: string; blocked: string }[])
  await expect.poll(async () => leaked.length + (await violations()).length, { timeout: 15_000 }).toBeGreaterThan(0)
  expect(leaked).toEqual([])
  expect(await violations()).toEqual([{ directive: 'frame-src', blocked: expect.stringMatching(/^https:\/\/example\.test/) }])
})

async function loosenFrameSrc(context: BrowserContext, which: 'proxy-page' | 'view-document'): Promise<{ rewritten: number; unchanged: number }> {
  const count = { rewritten: 0, unchanged: 0 }
  await context.route(/^http:\/\/127\.0\.0\.1:\d+\/.*\/views\//, async (route) => {
    const url = new URL(route.request().url())
    const response = await route.fetch()
    const csp = response.headers()['content-security-policy']
    const isProxyPage = Number(url.port) === fx.port
    if (!csp || isProxyPage !== (which === 'proxy-page')) return route.fulfill({ response })
    const loosened = csp.replace(/frame-src ([^;]*)/, (_, value: string) => ['frame-src', value.replace("'none'", '').trim(), 'https://example.test'].filter(Boolean).join(' '))
    if (loosened === csp) count.unchanged++
    else count.rewritten++
    return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': loosened } })
  })
  return count
}

async function navigateOutward(page: Page, context: BrowserContext, app: { appId: string; projectId: string | null }, expectLeak = false) {
  const leaked: string[] = []
  await context.route('https://example.test/**', (r) => {
    leaked.push(r.request().url())
    return r.fulfill({ body: 'leak' })
  })
  const id = fx.open(app, `ui://${app.appId}/main`)
  await mount(page, 'a', { ...app, instanceId: id })
  const inner = await innerFrame(page, 'a')
  const proxy = inner.parentFrame()!
  await proxy.evaluate(() => {
    const w = window as any
    w.__violations = []
    document.addEventListener('securitypolicyviolation', (e) => w.__violations.push({ directive: e.effectiveDirective, blocked: e.blockedURI }))
  })
  await inner.evaluate(() => {
    location.href = 'https://example.test/leak?secret=1'
  }).catch(() => {})
  const violations = () => proxy.evaluate(() => (window as any).__violations as { directive: string; blocked: string }[])
  await expect.poll(async () => (expectLeak ? leaked.length : leaked.length + (await violations().catch(() => [])).length), { timeout: 15_000 }).toBeGreaterThan(0)
  return { leaked, violations: await violations().catch(() => []) }
}

const BLOCKED = [{ directive: 'frame-src', blocked: expect.stringMatching(/^https:\/\/example\.test/) }]

test.describe('which CSP stops a frame navigating itself outward', () => {
  test('opaque origin: the proxy page carries the view CSP (buildViewCsp); with its frame-src loosened the navigation goes out', async ({ page, context }) => {
    const rewrites = await loosenFrameSrc(context, 'proxy-page')
    const { leaked } = await navigateOutward(page, context, { projectId: null, appId: 'fixture' }, true)
    expect(leaked).toEqual(['https://example.test/leak?secret=1'])
    expect(rewrites.rewritten).toBeGreaterThan(0)
  })

  test('per-app origin: the navigation is stopped', async ({ page, context }) => {
    const { leaked, violations } = await navigateOutward(page, context, { projectId: 'p1', appId: 'fixture-port' })
    expect(leaked).toEqual([])
    expect(violations).toEqual(BLOCKED)
  })

  test('per-app origin: loosening the proxy page (buildProxyCsp) lets it out', async ({ page, context }) => {
    const rewrites = await loosenFrameSrc(context, 'proxy-page')
    const { leaked } = await navigateOutward(page, context, { projectId: 'p1', appId: 'fixture-port' }, true)
    expect(leaked).toEqual(['https://example.test/leak?secret=1'])
    expect(rewrites.rewritten).toBeGreaterThan(0)
  })

  test("per-app origin: loosening the view's own document CSP (buildViewCsp) changes nothing", async ({ page, context }) => {
    const rewrites = await loosenFrameSrc(context, 'view-document')
    const { leaked, violations } = await navigateOutward(page, context, { projectId: 'p1', appId: 'fixture-port' })
    expect(leaked).toEqual([])
    expect(violations).toEqual(BLOCKED)
    expect(rewrites.rewritten).toBeGreaterThan(0)
    expect(rewrites.unchanged).toBe(0)
  })
})

test('per-app origin mode: gets a real origin on its own port, storage is separated per app, and reopening gets the same origin', async ({ page }) => {
  const idA = fx.open({ projectId: 'p1', appId: 'fixture-port' }, 'ui://fixture-port/main')
  const idB = fx.open({ projectId: 'p1', appId: 'other-port' }, 'ui://other-port/main')
  await mount(page, 'a', { appId: 'fixture-port', projectId: 'p1', instanceId: idA })
  await mount(page, 'b', { appId: 'other-port', projectId: 'p1', instanceId: idB })

  const a = (await entry(view(page, 'a'), 'connected')) as { origin: string; href: string; referrer: string }
  const b = (await entry(view(page, 'b'), 'connected')) as { origin: string }
  const portA = Number(new URL(a.origin).port)
  expect(new URL(a.origin).hostname).toBe('127.0.0.1')
  expect(portA).toBeGreaterThanOrEqual(20000)
  expect(portA).toBeLessThanOrEqual(32767)
  expect(b.origin).not.toBe(a.origin)
  expect(a.referrer).toBe('')
  const outerKey = new URL(page.frames().find((f) => f.url().includes('/views/') && f.url().includes(`:${fx.port}/`))!.url()).pathname.split('/')[1]!
  expect(a.href).not.toContain(outerKey)

  const innerA = await innerFrame(page, 'a')
  const innerB = await innerFrame(page, 'b')
  await innerA.evaluate(() => localStorage.setItem('who', 'fixture-port'))
  expect(await innerA.evaluate(() => localStorage.getItem('who'))).toBe('fixture-port')
  expect(await innerB.evaluate(() => localStorage.getItem('who'))).toBeNull()

  expect(await page.evaluate(() => (window as any).__appFrame.close('a'))).toBe('answered')
  const idA2 = fx.open({ projectId: 'p1', appId: 'fixture-port' }, 'ui://fixture-port/main')
  await mount(page, 'a2', { appId: 'fixture-port', projectId: 'p1', instanceId: idA2 })
  expect(((await entry(view(page, 'a2'), 'connected')) as { origin: string }).origin).toBe(a.origin)
  expect(await (await innerFrame(page, 'a2')).evaluate(() => localStorage.getItem('who'))).toBe('fixture-port')
})

test('a page on its own port reloads and follows a link to itself with what it stored, and neither a file beside it nor a service worker is there', async ({ page }) => {
  const instanceId = fx.open({ projectId: 'p1', appId: 'fixture-port' }, 'ui://fixture-port/main')
  await mount(page, 'a', { appId: 'fixture-port', projectId: 'p1', instanceId })
  const inner = await innerFrame(page, 'a')
  const address = inner.url()
  await inner.evaluate(() => localStorage.setItem('kept', 'yes'))

  const leave = (how: 'reload' | 'link') =>
    inner.evaluate((by) => {
      const link = Object.assign(document.createElement('a'), { href: '?page=2' })
      document.body.append(link)
      setTimeout(() => (by === 'link' ? link.click() : location.reload()))
    }, how)
  for (const [how, url] of [['reload', address], ['link', `${address}?page=2`]] as const) {
    const loaded = page.waitForEvent('framenavigated', (frame) => frame === inner)
    await leave(how)
    await loaded
    expect(inner.url()).toBe(url)
    await expect(inner.locator('#call')).toBeVisible()
    expect(await inner.evaluate(() => localStorage.getItem('kept'))).toBe('yes')
  }

  for (const beside of ['beside.js', '/beside.js']) expect((await page.request.get(new URL(beside, address).href)).status()).toBe(404)
  const worker = await inner.evaluate(async () => {
    try {
      await navigator.serviceWorker.register(location.href)
      return 'registered'
    } catch {
      return 'refused'
    }
  })
  expect(worker).toBe('refused')
})

test('a "state changed" signal goes out over centralu/notifications/changed once per change in value after init', async ({ page }) => {
  const idA = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  const idB = fx.open({ projectId: null, appId: 'other' }, 'ui://other/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: idA, changeSignal: 5 })
  await mount(page, 'b', { appId: 'other', projectId: null, instanceId: idB, changeSignal: 1 })
  const a = view(page, 'a')
  const b = view(page, 'b')
  expect(((await entry(a, 'connected')) as { hostCapabilities: { experimental: object } }).hostCapabilities.experimental).toEqual({
    'centralu/notifications/changed': {},
  })

  await a.locator('#call').click()
  await entry(a, 'call-result')
  await expect(a.locator('li[data-k="notification"]')).toHaveCount(0)

  await page.evaluate(() => (window as any).__appFrame.update('a', { changeSignal: 6 }))
  expect(await entry(a, 'notification')).toEqual({ method: 'centralu/notifications/changed', params: {} })
  await page.evaluate(() => (window as any).__appFrame.update('a', { changeSignal: 6 }))
  await page.evaluate(() => (window as any).__appFrame.update('a', { changeSignal: 7 }))
  await expect(a.locator('li[data-k="notification"]')).toHaveCount(2)
  await b.locator('#call').click()
  await entry(b, 'call-result')
  await expect(b.locator('li[data-k="notification"]')).toHaveCount(0)
})

test('a held view hears no change until it is shown, then one notification for all it missed', async ({ page }) => {
  const id = fx.open({ projectId: null, appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: null, instanceId: id, changeSignal: 1 })
  const a = view(page, 'a')
  const update = (patch: Record<string, unknown>) => page.evaluate((p) => (window as any).__appFrame.update('a', p), patch)
  const heard = a.locator('li[data-k="notification"]')
  const roundTrip = async (nth: number) => {
    await a.locator('#call').click()
    await entry(a, 'call-result', nth)
  }

  await update({ held: true })
  for (const changeSignal of [2, 3, 4]) await update({ changeSignal })
  await roundTrip(0)
  await expect(heard).toHaveCount(0)

  await update({ held: false })
  await expect(heard).toHaveCount(1)
  await roundTrip(1)
  await expect(heard).toHaveCount(1)

  await update({ held: true })
  await update({ held: false })
  await roundTrip(2)
  await expect(heard).toHaveCount(1)
})

test('the host\'s external_app_state_changed passes through the store and reaches only the open views of that app as a notification', async ({ page }) => {
  const idA = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
  const idB = fx.open({ projectId: 'p2', appId: 'fixture' }, 'ui://fixture/main')
  const idC = fx.open({ projectId: 'p1', appId: 'other' }, 'ui://other/main')
  await mount(page, 'a', { appId: 'fixture', projectId: 'p1', instanceId: idA })
  await mount(page, 'b', { appId: 'fixture', projectId: 'p2', instanceId: idB })
  await mount(page, 'c', { appId: 'other', projectId: 'p1', instanceId: idC })
  const hostSays = (appId: string, projectId: string | null) =>
    page.evaluate((e) => (window as any).__mock.emit({ type: 'external_app_state_changed', ...e }), { appId, projectId })

  await hostSays('fixture', 'p1')
  expect(await entry(view(page, 'a'), 'notification')).toEqual({ method: 'centralu/notifications/changed', params: {} })
  await hostSays('fixture', 'p1')
  await expect(view(page, 'a').locator('li[data-k="notification"]')).toHaveCount(2)
  await hostSays('fixture', null)

  for (const key of ['b', 'c']) {
    const v = view(page, key)
    await v.locator('#call').click()
    await entry(v, 'call-result')
    await expect(v.locator('li[data-k="notification"]')).toHaveCount(0)
  }
  await expect(view(page, 'a').locator('li[data-k="notification"]')).toHaveCount(2)
})

test('a view does not receive its own instance\'s change as a notification, but a different view of the same app does — and a burst of someone else\'s changes is not lost either', async ({ page }) => {
  const idA = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
  const idB = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
  await mount(page, 'a', { appId: 'fixture', projectId: 'p1', instanceId: idA })
  await mount(page, 'b', { appId: 'fixture', projectId: 'p1', instanceId: idB })
  const a = view(page, 'a')
  const b = view(page, 'b')
  const heard = (v: FrameLocator) => v.locator('li[data-k="notification"]')
  const change = (cause?: Record<string, unknown>) => ({ type: 'external_app_state_changed', appId: 'fixture', projectId: 'p1', ...(cause ? { cause } : {}) })
  const hostSays = (...events: Record<string, unknown>[]) =>
    page.evaluate((es) => es.forEach((e) => (window as any).__mock.emit(e)), events)
  const roundTrip = async (v: FrameLocator, nth: number) => {
    await v.locator('#call').click()
    await entry(v, 'call-result', nth)
  }

  await hostSays(change({ kind: 'view', instanceId: idA }))
  await expect(heard(b)).toHaveCount(1)
  await roundTrip(a, 0)
  await expect(heard(a)).toHaveCount(0)
  await hostSays(change({ kind: 'view', instanceId: idB }))
  await expect(heard(a)).toHaveCount(1)
  await roundTrip(b, 0)
  await expect(heard(b)).toHaveCount(1)
  await hostSays(change({ kind: 'session', sessionId: 's1' }))
  await expect(heard(a)).toHaveCount(2)
  await expect(heard(b)).toHaveCount(2)
  await hostSays(change())
  await expect(heard(a)).toHaveCount(3)
  await expect(heard(b)).toHaveCount(3)
  await hostSays(change({ kind: 'view', instanceId: idB }), change({ kind: 'view', instanceId: idA }))
  await expect(heard(a)).toHaveCount(4)
  await expect(heard(b)).toHaveCount(4)
})

test('a view that does not know this extension notification simply ignores it', async ({ page }) => {
  const id = fx.open({ projectId: null, appId: 'plain' }, 'ui://plain/main')
  await mount(page, 'p', { appId: 'plain', projectId: null, instanceId: id, changeSignal: 1 })
  const v = view(page, 'p')
  await entry(v, 'connected')
  await page.evaluate(() => (window as any).__appFrame.update('p', { changeSignal: 2 }))
  await page.evaluate(() => (window as any).__appFrame.update('p', { changeSignal: 3 }))
  await v.locator('#call').click()
  expect(await entry(v, 'call-result')).toMatchObject({ appId: 'plain' })
  await expect(v.locator('li[data-k="notification"]')).toHaveCount(0)
  await expect(v.locator('li[data-k$="-error"]')).toHaveCount(0)
})

test('a view that is not open fails with a reason', async ({ page }) => {
  await page.evaluate(() => (window as any).__appFrame.mount('x', { appId: 'fixture', projectId: null, instanceId: 'A'.repeat(22) }))
  await expect(page.getByTestId('app-frame-error')).toContainText('This mini app view is not open')
})

test.describe('after the connection comes back to another host', () => {
  const resync = (page: Page) => page.evaluate(() => (window as any).__mock.setConnectionState('resync_required'))

  for (const early of [false, true]) {
    test(`a first address read dropped during a swap recovers (early resync: ${early})`, async ({ page }) => {
      const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
      await page.evaluate(({ id, early }) => {
        const w = window as any
        const mock = w.__mock
        const read = mock.viewFrameProvider
        let dropped = false
        mock.viewFrameProvider = async (...args: unknown[]) => {
          if (!dropped) {
            dropped = true
            mock.setConnectionState('disconnected')
            if (early) mock.setConnectionState('resync_required')
            throw Object.assign(new Error('Connection lost'), { code: 'connection_lost' })
          }
          return read(...args)
        }
        w.__appFrame.mount('first-open', { appId: 'fixture', projectId: 'p1', instanceId: id })
      }, { id, early })
      const frame = page.getByTestId('frame-first-open')
      if (!early) {
        await expect(frame.getByTestId('app-frame-loading')).toHaveText('Reconnecting…')
        await page.evaluate(() => (window as any).__mock.setConnectionState('resync_required'))
      }
      await expect(frame.getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
      await expect(frame.getByTestId('app-frame-error')).toHaveCount(0)
    })
  }

  test('retries an address read the mock transport drops during a host swap', async ({ page }) => {
    const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
    await mount(page, 'dropped', { appId: 'fixture', projectId: 'p1', instanceId: id })
    await page.evaluate(() => {
      const mock = (window as any).__mock
      const viewFrame = mock.viewFrameProvider
      let dropped = false
      mock.viewFrameProvider = async (appId: string, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }) => {
        if (!dropped) {
          dropped = true
          mock.setConnectionState('disconnected')
          throw Object.assign(new Error('Connection lost'), { code: 'connection_lost', retryable: false })
        }
        return viewFrame(appId, instanceId, opts)
      }
    })

    await resync(page)
    await expect(page.getByTestId('frame-dropped').getByTestId('app-frame')).toHaveAttribute('data-phase', 'reconnecting')
    await expect(page.getByTestId('frame-dropped').getByTestId('app-frame-loading')).toHaveText('Reconnecting…')

    await page.evaluate(() => (window as any).__mock.setConnectionState('connected'))
    await expect(page.getByTestId('frame-dropped').getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
    await expect(page.getByTestId('frame-dropped').getByTestId('app-frame-error')).toHaveCount(0)
  })

  test('a loaded frame bounds repeated dropped reads even when every reconnect resyncs', async ({ page }) => {
    const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
    await mount(page, 'bounded', { appId: 'fixture', projectId: 'p1', instanceId: id })
    await page.evaluate(() => {
      const w = window as any
      w.__droppedReads = 0
      w.__mock.viewFrameProvider = async () => {
        w.__droppedReads++
        w.__mock.setConnectionState('disconnected')
        w.__mock.setConnectionState('resync_required')
        throw Object.assign(new Error('Connection lost'), { code: 'connection_lost' })
      }
      w.__mock.setConnectionState('resync_required')
    })
    await expect(page.getByTestId('frame-bounded').getByTestId('app-frame-error')).toContainText('kept disconnecting')
    expect(await page.evaluate(() => (window as any).__droppedReads)).toBe(4)
  })

  test('the same address leaves the view alone: no reload, the state it built is still there, and it keeps calling', async ({ page }) => {
    const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
    await mount(page, 'a', { appId: 'fixture', projectId: 'p1', instanceId: id, toolInput: { q: 'kept' } })
    const v = view(page, 'a')
    await v.locator('#call').click()
    await entry(v, 'call-result')
    expect(frameCalls).toBe(1)

    await resync(page)
    await expect.poll(() => frameCalls).toBe(2)
    await expect(v.locator('li[data-k="connected"]')).toHaveCount(1)
    await expect(v.locator('li[data-k="call-result"]')).toHaveCount(1)
    await expect(page.getByTestId('frame-a').getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
    await v.locator('#call').click()
    await expect(v.locator('li[data-k="call-result"]')).toHaveCount(2)
  })

  test('another address is loaded, and the bridge connects to the new view the way the first load did', async ({ page }) => {
    const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
    await mount(page, 'a', { appId: 'fixture', projectId: 'p1', instanceId: id, toolInput: { q: 'moved' } })
    const v = view(page, 'a')
    await entry(v, 'tool-input')

    const next = await startFixtureHost({ 'fixture ui://fixture/main': { html: fixtureViewHtml() } })
    try {
      expect(next.views.restore([{ id, app: { projectId: 'p1', appId: 'fixture' }, uri: 'ui://fixture/main' }])).toEqual([id])
      serving = next
      await resync(page)
      await expect.poll(() => page.frames().some((f) => f.url().startsWith(`http://127.0.0.1:${next.port}/`))).toBe(true)
      await expect(page.getByTestId('frame-a').getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
      expect(await entry(v, 'tool-input')).toEqual({ q: 'moved' })
      await v.locator('#call').click()
      expect(await entry(v, 'call-result')).toEqual({ appId: 'fixture', tool: 'increment', args: { by: 2 } })
    } finally {
      serving = fx
      await next.close()
    }
  })

  test('a host that no longer has the view fails it with the reason, as a first load would', async ({ page }) => {
    const id = fx.open({ projectId: 'p1', appId: 'fixture' }, 'ui://fixture/main')
    await mount(page, 'a', { appId: 'fixture', projectId: 'p1', instanceId: id })
    fx.views.close(id)
    await resync(page)
    await expect(page.getByTestId('app-frame-error')).toContainText('This mini app view is not open')
  })
})
