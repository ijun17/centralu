import { App as VendorApp, PostMessageTransport as VendorTransport } from '@modelcontextprotocol/ext-apps'
import { AppBridge, PostMessageTransport as WindowTransport, type McpUiHostCapabilities } from '@modelcontextprotocol/ext-apps/app-bridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { App, PostMessageTransport } from '../../../app-runtime/src/view.mjs'

const INFO = { name: 'a-screen', version: '1.0.0' }
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
const numbers = z.object({ n: z.number() })
const n = { params: numbers }

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Heard = Record<'results' | 'events' | 'warnings' | 'errors' | 'wire', unknown[]>
type Screen = typeof VendorApp
type Args = ConstructorParameters<Screen>

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const shapeOf = (e: unknown) => (e instanceof Error ? { name: e.name, message: e.message, code: Reflect.get(e, 'code'), data: Reflect.get(e, 'data') } : e)

function openPage(Bridge: Screen) {
  const heard: Heard = { results: [], events: [], warnings: [], errors: [], wire: [] }
  const messages = new EventTarget()
  const arrive = (data: unknown, source: unknown) => setTimeout(() => messages.dispatchEvent(Object.assign(new Event('message'), { data, source })))
  const carry = (from: string, source: () => object) => (data: unknown) => {
    const copy: unknown = structuredClone(data)
    heard.wire.push([from, copy])
    arrive(copy, source())
  }
  const frame: { postMessage: (data: unknown) => void } = { postMessage: carry('window', () => parent) }
  const parent: typeof frame = { postMessage: carry('screen', () => frame) }
  const page = { height: 99.2, resized: () => {} }
  const screen = { style: { height: 'auto' }, getBoundingClientRect: () => ({ height: page.height }) }
  vi.stubGlobal('window', { parent, innerWidth: 320.4, addEventListener: messages.addEventListener.bind(messages), removeEventListener: messages.removeEventListener.bind(messages) })
  vi.stubGlobal('document', { documentElement: screen, body: {} })
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => setTimeout(draw, 16))
  vi.stubGlobal('ResizeObserver', class {
    constructor(changed: () => void) {
      page.resized = changed
    }
    observe() {}
    disconnect() {
      page.resized = () => heard.events.push('no longer measured')
    }
  })
  vi.spyOn(console, 'warn').mockImplementation((line) => void heard.warnings.push(line))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'debug').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const offers: McpUiHostCapabilities = { openLinks: {}, serverTools: {}, serverResources: {}, logging: {}, sampling: {} }
  const host = new AppBridge(null, { name: 'Centralu', version: '2.0.0' }, offers, { hostContext: { theme: 'dark', locale: 'en' } })
  host.oncalltool = async ({ name, arguments: given }, { mcpReq }) => {
    if (name === 'refuse') throw Object.assign(new Error('not today'), { code: -32050, data: { until: 'tomorrow' } })
    if (name === 'hang') return new Promise(() => mcpReq.signal.addEventListener('abort', () => heard.events.push(['the window heard the cancel', mcpReq.signal.reason])))
    return { ...text(name), structuredContent: { given } }
  }
  host.onreadresource = async ({ uri }) => ({ contents: [{ uri, text: 'read' }] })
  host.onlistresources = async () => ({ resources: [{ uri: 'data://one', name: 'one' }] })
  host.oncreatesamplingmessage = async () => ({ model: 'a-model', role: 'assistant', content: { type: 'text', text: 'sampled' } })
  host.onmessage = async () => ({ isError: true })
  host.onopenlink = async () => ({})
  host.onupdatemodelcontext = async () => ({})
  host.ondownloadfile = async () => ({})
  host.onrequestdisplaymode = async ({ mode }) => ({ mode })

  const hear = (what: string) => (...given: unknown[]) => void heard.events.push([what, ...given])
  const make = (...[capabilities, options]: [Args[1]?, Args[2]?]) => {
    const app = new Bridge(INFO, capabilities, options)
    app.onerror = (e) => heard.errors.push(e.message)
    app.onclose = hear('closed')
    return app
  }
  const tell = async (ask: () => unknown, ms = 10) => {
    const asked = heard.results.push('no answer') - 1
    void Promise.resolve().then(ask).then((value) => (heard.results[asked] = value), (e) => (heard.results[asked] = ['refused', shapeOf(e)]))
    await wait(ms)
  }
  const meet = async (app: VendorApp, transport?: WindowTransport) => {
    await host.connect(new WindowTransport(frame as never, frame as never))
    await tell(() => app.connect(transport))
  }
  const post = async (message: Record<string, unknown>, source: unknown = parent) => {
    arrive({ jsonrpc: '2.0', ...message }, source)
    await wait(10)
  }
  return { Bridge, heard, page, offers, screen, host, make, hear, tell, meet, post }
}
type Page = ReturnType<typeof openPage>

const CASES: Record<string, (page: Page) => Promise<unknown>> = {
  'connects with no transport and no capabilities named, and keeps what the window says of itself': async ({ make, meet, tell, heard }) => {
    const app = make()
    heard.results.push(app.getHostCapabilities(), app.getHostVersion(), app.getHostContext())
    await meet(app)
    heard.results.push(app.getHostCapabilities(), app.getHostVersion(), app.getHostContext())
    await tell(() => app.connect())
  },
  'asks the window for each thing': async ({ make, meet, tell }) => {
    const app = make()
    await meet(app)
    await tell(() => app.callServerTool({ name: 'echo', arguments: { a: 1 } }))
    await tell(() => app.readServerResource({ uri: 'data://one' }))
    await tell(() => app.listServerResources({}))
    await tell(() => app.createSamplingMessage({ messages: [{ role: 'user', content: { type: 'text', text: 'hi' } }], maxTokens: 9 }))
    await tell(() => app.sendMessage({ role: 'user', content: [] }))
    await tell(() => app.updateModelContext(text('the person looks at item 3')))
    await tell(() => app.openLink({ url: 'https://example.test' }))
    await tell(() => app.sendOpenLink({ url: 'https://example.test' }))
    await tell(() => app.downloadFile({ contents: [] }))
    await tell(() => app.requestDisplayMode({ mode: 'fullscreen' }))
  },
  'tells the window': async ({ make, meet, tell }) => {
    const app = make()
    await meet(app)
    await tell(() => app.sendLog({ level: 'info', data: 'a line' }))
    await tell(() => app.sendSizeChanged({ width: 1, height: 2 }))
    await tell(() => app.requestTeardown())
    await tell(() => app.sendToolListChanged())
  },
  'hears each event, by its setter and by any number of listeners': async ({ host, make, meet, hear, heard }) => {
    const app = make()
    const second = hear('second')
    app.ontoolinput = hear('replaced')
    app.ontoolinput = hear('input')
    app.addEventListener('toolinput', second)
    app.addEventListener('toolinput', hear('third'))
    app.ontoolinputpartial = hear('partial')
    app.ontoolresult = hear('result')
    app.ontoolcancelled = hear('cancelled')
    app.onhostcontextchanged = hear('context')
    await meet(app)
    await host.sendToolInput({ arguments: { a: 1 } })
    await host.sendToolInputPartial({ arguments: {} })
    await host.sendToolResult(text('done'))
    await host.sendToolCancelled({ reason: 'the person stopped it' })
    await wait(10)
    app.removeEventListener('toolinput', second)
    app.ontoolresult = undefined
    heard.results.push(app.ontoolresult, typeof app.ontoolinput, app.ontoolcancelled?.length)
    host.setHostContext({ theme: 'light', locale: 'en' })
    await host.sendToolInput({ arguments: { a: 2 } })
    await host.sendToolResult(text('unheard'))
    await wait(10)
    heard.results.push(app.getHostContext())
  },
  'answers the window, and says why when it cannot': async ({ host, make, meet, tell, hear, heard }) => {
    const app = make({ tools: {} })
    app.onteardown = async (params, { mcpReq }) => (hear('teardown')(params, mcpReq.method), {})
    app.oncalltool = async ({ name }) => {
      if (name === 'coded') throw Object.assign(new Error('full'), { code: -32001, data: [1] })
      if (name === 'plain') throw new Error('broken')
      return text(name)
    }
    app.onlisttools = async () => ({ tools: [] })
    await meet(app)
    await tell(() => host.teardownResource({}))
    for (const name of ['one', 'coded', 'plain']) await tell(() => host.callTool({ name }))
    await tell(() => host.listTools({}))
    await tell(() => host.request({ method: 'ping' }))
    await tell(() => host.request({ method: 'x/unknown', params: {} }, z.any()))
    app.oncalltool = undefined
    heard.results.push(app.oncalltool, typeof app.onteardown)
    await tell(() => host.callTool({ name: 'one' }))
    app.onteardown = undefined
    app.onteardown = async () => ({})
    app.onteardown = async () => ({})
  },
  'stops answering a request the window has given up, and one that was open when it closed': async ({ host, make, meet, tell, hear }) => {
    const app = make()
    app.onteardown = (_, { mcpReq }) => new Promise((done) => mcpReq.signal.addEventListener('abort', () => (hear('given up')(shapeOf(mcpReq.signal.reason)), done({}))))
    await meet(app)
    await tell(() => host.teardownResource({}, { timeout: 5 }), 20)
    await tell(() => host.teardownResource({}))
    await tell(() => app.close())
  },
  'asks back from inside an answer': async ({ host, make, meet, tell }) => {
    const app = make()
    app.onteardown = async (_, { mcpReq }) => {
      await mcpReq.notify({ method: 'notifications/message', params: { level: 'info', data: 'saving' } })
      return { saved: await mcpReq.send({ method: 'tools/call', params: { name: 'save' } }) }
    }
    await meet(app)
    await tell(() => host.teardownResource({}))
  },
  'offers tools of its own': async ({ host, make, meet, tell, heard }) => {
    const app = make()
    const add = app.registerTool('add', { title: 'Add', description: 'Adds one', inputSchema: numbers, outputSchema: numbers, annotations: { readOnlyHint: true }, _meta: { a: 1 } }, async ({ n }) => ({ content: [], structuredContent: { n: n < 0 ? ('less' as never) : n + 1 } }))
    const bare = app.registerTool('bare', {}, () => ({ ...text('no input'), isError: true }))
    heard.results.push((() => { try { return app.registerTool('add', {}, () => text('')) } catch (e) { return shapeOf(e) } })())
    await meet(app)
    const call = (name: string, given?: Record<string, unknown>) => tell(() => host.callTool({ name, arguments: given }))
    await tell(() => host.listTools({}))
    await call('add', { n: 1 })
    await call('add', { n: 'one' })
    await call('add', { n: -1 })
    await call('add')
    await call('bare')
    await call('nowhere')
    add.disable()
    await call('add', { n: 1 })
    await tell(() => host.listTools({}))
    add.enable()
    add.update({ description: 'Adds 1' })
    bare.remove()
    bare.remove()
    await tell(() => host.listTools({}))
    await call('bare')
    app.registerTool('late', {}, () => text('late'))
    await call('late')
  },
  'is refused by the window, and refuses a tool named by a bare string': async ({ make, meet, tell }) => {
    const app = make()
    await meet(app)
    await tell(() => app.callServerTool({ name: 'refuse' }))
    await tell(() => app.callServerTool('echo' as never))
  },
  'waits a minute for an answer, longer while a tool reports, and never past the total it was given': async ({ host, make, meet, tell, hear }) => {
    const app = make()
    host.onreadresource = () => new Promise(() => {})
    await meet(app)
    await tell(() => app.readServerResource({ uri: 'data://slow' }), 59_000)
    await wait(2_000)
    await tell(() => app.readServerResource({ uri: 'data://slow' }, { timeout: 50 }), 60)
    const report = (progressToken: number, progress: number) => host.notification({ method: 'notifications/progress', params: { progressToken, progress, message: 'still at it' } })
    await tell(() => app.callServerTool({ name: 'hang', _meta: { mine: 1 } }), 50_000)
    await report(3, 1)
    await wait(50_000)
    await report(3, 2)
    await wait(61_000)
    await report(3, 3)
    await tell(() => app.callServerTool({ name: 'hang' }, { onprogress: hear('progress'), timeout: 100, maxTotalTimeout: 150 }), 90)
    await report(4, 1)
    await wait(70)
    await report(4, 2)
    await tell(() => app.readServerResource({ uri: 'data://slow' }, { onprogress: hear('progress'), timeout: 100 }), 90)
    await report(5, 1)
    await wait(20)
  },
  'gives a request up when its caller does': async ({ make, meet, tell }) => {
    const app = make()
    await meet(app)
    const given = new AbortController()
    await tell(() => app.callServerTool({ name: 'hang' }, { signal: given.signal }))
    given.abort('the person left')
    await wait(10)
    await tell(() => app.callServerTool({ name: 'echo' }, { signal: given.signal }))
    await tell(() => app.callServerTool({ name: 'echo' }, { signal: AbortSignal.abort() }))
  },
  'refuses what was open when it closes and what comes after, and can connect again': async ({ host, make, meet, tell, hear }) => {
    const app = make()
    await meet(app)
    await tell(() => app.callServerTool({ name: 'hang' }, { onprogress: hear('progress') }))
    await tell(() => app.close())
    await tell(() => app.callServerTool({ name: 'echo' }))
    await tell(() => app.sendLog({ level: 'info', data: 'late' }))
    await tell(() => app.close())
    await host.close()
    await meet(app)
    await tell(() => app.callServerTool({ name: 'echo' }))
  },
  'closes again when the window refuses it': async ({ host, make, meet }) => {
    host.removeRequestHandler('ui/initialize')
    await meet(make())
  },
  'warns of a call or a handler that comes too early or too late': async ({ make, meet, tell, hear }) => {
    const app = make()
    await tell(() => app.openLink({ url: 'https://example.test' }))
    await tell(() => app.callServerTool({ name: 'echo' }))
    await tell(() => app.sendToolListChanged())
    app.addEventListener('toolcancelled', hear('early'))
    await meet(app)
    app.ontoolcancelled = hear('in time, as one was there')
    app.onhostcontextchanged = hear('any time')
    app.ontoolresult = undefined
    app.ontoolresult = hear('late')
    app.ontoolresult = hear('late again')
    await tell(() => app.addEventListener('nothing' as never, hear('never')))
  },
  'refuses the same when it is strict': async ({ make, meet, tell, hear }) => {
    const app = make({}, { strict: true })
    await tell(async () => app.openLink({ url: 'https://example.test' }))
    await tell(() => app.callServerTool({ name: 'echo' }))
    await meet(app)
    await tell(() => (app.ontoolresult = hear('late')))
    await tell(() => app.callServerTool({ name: 'echo' }))
  },
  'takes an author\'s own handlers': async ({ host, make, meet, tell, hear, heard }) => {
    const app = make()
    app.setRequestHandler('x/double', { ...n, result: numbers }, ({ n }, { mcpReq }) => (hear('asked')(mcpReq.method), { n: n * 2 }))
    app.setNotificationHandler('x/told', n, hear('told'))
    app.setNotificationHandler('x/breaks', n, () => { throw new Error('a fault of the author') })
    app.fallbackNotificationHandler = async ({ method, params }) => hear('fallback')(method, params)
    await tell(() => app.setNotificationHandler('x/told', n, hear('twice')))
    await tell(() => app.setNotificationHandler('ui/notifications/host-context-changed', n, hear('twice')))
    await tell(() => app.setRequestHandler('ping', () => ({})))
    await tell(() => app.assertCanSetRequestHandler('x/double'))
    await tell(() => app.assertCanSetRequestHandler('x/free'))
    await meet(app)
    const double = (n: unknown) => tell(() => host.request({ method: 'x/double', params: { n } }, z.any()))
    await double(4)
    await double('four')
    for (const method of ['x/told', 'x/breaks', 'x/else']) await host.notification({ method, params: { n: 1 } })
    await host.notification({ method: 'x/told', params: { n: 'one' } })
    await wait(10)
    app.removeRequestHandler('x/double')
    app.removeNotificationHandler('x/told')
    await double(4)
    await host.notification({ method: 'x/told', params: { n: 1 } })
    app.fallbackRequestHandler = async ({ method }) => ({ method })
    await double(4)
    heard.results.push(app.transport !== undefined)
  },
  'takes the older form of a handler, where one schema holds the method': async ({ host, make, meet, tell, hear, heard }) => {
    const app = make()
    const handle = app.setRequestHandler as unknown as (schema: unknown, handler: (request: unknown, extra: Record<string, unknown>) => unknown) => void
    const listen = app.setNotificationHandler as unknown as (schema: unknown, handler: (notification: unknown) => void) => void
    handle(z.object({ method: z.literal('x/double'), params: numbers }), (request, { requestId, sendRequest, sendNotification, signal }) => {
      hear('asked')(request, requestId, typeof sendRequest, typeof sendNotification, signal instanceof AbortSignal)
      return {}
    })
    listen(z.object({ method: z.literal('x/told'), params: numbers }), (notification) => hear('told')(notification))
    await meet(app)
    await tell(() => host.request({ method: 'x/double', params: { n: 2 } }, z.any()))
    await host.notification({ method: 'x/told', params: { n: 1 } })
    await wait(10)
    heard.warnings = heard.warnings.filter((line) => !String(line).includes('is deprecated'))
  },
  'checks an answer with the author\'s own schema': async ({ make, meet, tell }) => {
    const app = make()
    await meet(app)
    await tell(() => app.request({ method: 'tools/call', params: { name: 'echo' } }, z.object({ content: z.array(z.any()).transform((c) => c.length) })))
    await tell(() => app.request({ method: 'tools/call', params: { name: 'echo' } }, numbers))
    await tell(() => app.request({ method: 'tools/call', params: { name: 'hang' } }, z.any(), { timeout: 5 }), 20)
    await tell(() => app.request({ method: 'tools/call', params: { name: 'hang' } }, { timeout: 5 }), 20)
  },
  'sends a debounced notification once, and asks only what the window can when told to check': async ({ offers, make, meet, tell }) => {
    delete offers.sampling
    const app = make({}, { enforceStrictCapabilities: true, debouncedNotificationMethods: ['x/moved'] })
    await meet(app)
    await tell(() => Promise.all([1, 2].map(() => app.notification({ method: 'x/moved' }))))
    await tell(() => app.notification({ method: 'x/moved' }))
    await tell(() => Promise.all([1, 2].map(() => app.notification({ method: 'x/moved', params: {} }))))
    await tell(() => app.createSamplingMessage({ messages: [], maxTokens: 1 }))
  },
  'needs the tools capability before it answers for tools': async ({ make, meet, tell }) => {
    const app = make()
    await tell(() => (app.oncalltool = async () => text('')))
    await meet(app)
    await tell(() => app.registerTool('late', {}, () => text('')))
  },
  'measures itself by default, once a frame and only when it changed': async ({ page, screen, make, meet, heard }) => {
    const app = make()
    await meet(app)
    await wait(50)
    page.resized()
    await wait(50)
    page.height = 140
    page.resized()
    page.resized()
    await wait(50)
    heard.results.push(screen.style.height)
    app.setupSizeChangedNotifications()()
    page.resized()
  },
  'tells no size of a page that has none': async ({ page, make, meet }) => {
    page.height = 0
    vi.stubGlobal('window', { ...window, innerWidth: 0 })
    await meet(make())
    await wait(50)
  },
  'calls what an author sets with the app as this, and names every fault of a schema': async ({ host, make, meet, tell, heard }) => {
    const two = z.object({ a: z.number(), b: z.object({ c: z.string() }) })
    const app = make({ tools: {} })
    app.onteardown = function (this: VendorApp) { return { knows: this.getHostVersion()?.name } }
    app.setRequestHandler('x/two', { params: two }, () => { throw Object.assign(new Error('gone'), { code: -32002 }) })
    app.registerTool('two', { inputSchema: two }, () => text('never'))
    app.registerTool('silent', {}, () => undefined as never)
    await meet(app)
    await tell(() => host.teardownResource({}))
    await tell(() => host.request({ method: 'x/two', params: {} }, z.any()))
    await tell(() => host.request({ method: 'x/two', params: { a: 1, b: { c: '' } } }, z.any()))
    await tell(() => host.callTool({ name: 'two', arguments: {} }))
    await tell(() => host.callTool({ name: 'silent' }))
    await tell(() => app.request({ method: 'tools/call', params: { name: 'echo' } }, two))
    for (const set of [app.setRequestHandler, app.setNotificationHandler] as unknown as ((...given: unknown[]) => void)[]) await tell(() => set(`x/none${heard.results.length}`, n))
  },
  'hears what was changed among the listeners while they are called': async ({ host, make, meet, hear }) => {
    const app = make()
    const gone = hear('taken away')
    app.addEventListener('toolinput', gone)
    const once = () => (hear('once')(), app.removeEventListener('toolinput', once))
    app.addEventListener('toolinput', once)
    app.addEventListener('toolinput', hear('after it'))
    app.ontoolinput = () => (app.removeEventListener('toolinput', gone), app.addEventListener('toolinput', hear('added')))
    await meet(app)
    await host.sendToolInput({ arguments: {} })
    await wait(10)
  },
  'leaves an author\'s own answer for tools alone once its first tool was taken away': async ({ host, make, meet, tell }) => {
    const app = make()
    app.registerTool('first', {}, () => text('first')).remove()
    app.oncalltool = async () => text('the author answers')
    app.registerTool('second', {}, () => text('second'))
    await meet(app)
    await tell(() => host.callTool({ name: 'second' }))
  },
  'closes and connects again when a callback throws or gives up a request': async ({ host, make, meet, tell }) => {
    const app = make({}, { autoResize: false })
    const given = new AbortController()
    app.onclose = () => given.abort('closing')
    const transport = new WindowTransport(window.parent, window.parent)
    transport.onclose = () => { throw new Error('a fault of the author') }
    await meet(app, transport)
    await tell(() => app.callServerTool({ name: 'hang' }, { signal: given.signal }))
    await tell(() => app.readServerResource({ uri: 'data://one' }, { timeout: null } as never))
    await tell(() => app.close())
    await host.close()
    await meet(app)
    await tell(() => app.callServerTool({ name: 'echo' }))
  },
  'keeps apart two requests of one id, from before and after a new connection': async ({ host, make, meet, post, tell, hear }) => {
    const app = make({}, { autoResize: false })
    const open: (() => void)[] = []
    app.onteardown = (_, { mcpReq }) => new Promise((done) => {
      open.push(() => done({}))
      mcpReq.signal.addEventListener('abort', () => hear('given up')(shapeOf(mcpReq.signal.reason)))
    })
    await meet(app)
    await post({ id: 500, method: 'ui/resource-teardown', params: {} })
    await tell(() => app.close())
    await host.close()
    await meet(app)
    await post({ id: 500, method: 'ui/resource-teardown', params: {} })
    open[0]?.()
    await post({ method: 'notifications/cancelled', params: { requestId: 500, reason: 'the window left' } })
  },
  'lets a subclass name its own fields, and answer for a method of the app': async ({ Bridge, host, meet, tell, hear }) => {
    class Mine extends Bridge {
      _host = 'my own'
      _listeners = [this._host]
      override openLink: VendorApp['openLink'] = async ({ url }) => (hear('opened by the subclass')(url, this._host, this._listeners), {})
    }
    const app = new Mine(INFO)
    app.onhostcontextchanged = hear('context')
    await meet(app)
    host.setHostContext({ theme: 'light', locale: 'en' })
    await tell(() => app.openLink({ url: 'https://example.test' }))
    await tell(() => app.sendOpenLink({ url: 'https://example.test' }))
  },
  'takes back a request that a transport refuses to send': async ({ make, meet, tell }) => {
    const app = make({}, { autoResize: false })
    const transport = new WindowTransport(window.parent, window.parent)
    await meet(app, transport)
    transport.send = () => { throw new Error('no way out') }
    await tell(() => app.callServerTool({ name: 'echo' }, { timeout: 5 }), 50)
  },
  'measures nothing when told not to': async ({ make, meet }) => {
    await meet(make({}, { autoResize: false }))
  },
  'hears only its window, and reports what it cannot place': async ({ make, meet, post, hear }) => {
    const app = make()
    app.fallbackNotificationHandler = async ({ method }) => hear('fallback')(method)
    await meet(app)
    await post({ method: 'x/stranger' }, {})
    await post({ jsonrpc: undefined, method: 'x/other-protocol' })
    await post({ id: 77, result: {} })
    await post({ method: 'notifications/progress', params: { progressToken: 77, progress: 1 } })
    await post({ method: 'x/window' })
  },
  'keeps the callbacks a transport came with': async ({ make, meet, tell, hear }) => {
    const app = make({}, { autoResize: false })
    const transport = new WindowTransport(window.parent, window.parent)
    Object.assign(transport, { onclose: hear('transport closed'), onerror: hear('transport error'), onmessage: () => hear('transport message')() })
    await meet(app, transport)
    transport.onerror?.(new Error('a fault'))
    await tell(() => app.close())
  },
}

describe('our screen bridge does what the vendor\'s App does', () => {
  async function record(Bridge: Screen, run: (page: Page) => Promise<unknown>): Promise<Heard> {
    const page = openPage(Bridge)
    await run(page)
    await wait(100)
    vi.clearAllTimers()
    return page.heard
  }

  it.each(Object.entries(CASES))('%s', async (_, run) => {
    const vendor = await record(VendorApp, run)
    expect(vendor.wire.length).toBeGreaterThan(1)
    expect(await record(App, run)).toEqual(vendor)
  })
})

describe('every public name of the vendor is there, and no other', () => {
  const internalTo = <T,>() => <N extends string>(...names: (N extends keyof T ? never : N)[]): string[] => names
  const namesOf = (thing: object, internal: string[] = []): string[] => {
    const names = new Set<string>()
    for (let at: object | null = thing; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) for (const name of Object.getOwnPropertyNames(at)) names.add(name)
    return [...names].filter((name) => !name.startsWith('_') && !internal.includes(name)).sort()
  }

  it('App', () => {
    const internal = internalTo<VendorApp>()('options', 'eventSchemas', 'replaceRequestHandler', 'setEventHandler', 'getEventHandler', 'warnIfRequestHandlerReplaced', 'buildContext', 'registerAppCapabilities', 'ensureToolHandlersInitialized', 'assertCapabilityForMethod', 'assertRequestHandlerCapability', 'assertNotificationCapability')
    expect(namesOf(new App(INFO))).toEqual(namesOf(new VendorApp(INFO), internal))
  })
  it('PostMessageTransport', () => {
    const at = {} as Window
    const internal = internalTo<VendorTransport>()('eventTarget', 'eventSource', 'messageListener')
    expect(namesOf(new PostMessageTransport(at, at), internal)).toEqual(namesOf(new VendorTransport(at, at), internal))
  })
})
