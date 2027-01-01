const PROTOCOL_VERSION = '2026-01-26'
const REQUEST_TIMEOUT_MS = 60_000

const ASKS = {
  readServerResource: 'resources/read',
  listServerResources: 'resources/list',
  createSamplingMessage: 'sampling/createMessage',
  sendMessage: 'ui/message',
  updateModelContext: 'ui/update-model-context',
  openLink: 'ui/open-link',
  downloadFile: 'ui/download-file',
  requestDisplayMode: 'ui/request-display-mode',
}
const TELLS = {
  sendLog: 'notifications/message',
  requestTeardown: 'ui/notifications/request-teardown',
  sendSizeChanged: 'ui/notifications/size-changed',
}
const HEARS = {
  toolinput: 'ui/notifications/tool-input',
  toolinputpartial: 'ui/notifications/tool-input-partial',
  toolresult: 'ui/notifications/tool-result',
  toolcancelled: 'ui/notifications/tool-cancelled',
  hostcontextchanged: 'ui/notifications/host-context-changed',
}
const ANSWERS = { onteardown: 'ui/resource-teardown', oncalltool: 'tools/call', onlisttools: 'tools/list' }

const failure = (name, code, message, data) => Object.assign(new Error(message), { name, code, data })
const timedOut = (message, data) => failure('SdkError', 'REQUEST_TIMEOUT', message, data)

async function parsed(schema, value, refusal, between = ', ') {
  const { issues, value: result } = await schema['~standard'].validate(value)
  if (issues?.length) throw refusal(issues.map(({ path, message }) => (path?.length ? `${path.map((p) => p.key ?? p).join('.')}: ${message}` : message)).join(between))
  return result
}

function handlerOf([method, ...given]) {
  const old = method.shape
  const name = old ? old.method.value : method
  const [schemas, handler] = old ? [old, given[0]] : given
  if (!handler) return [name, typeof schemas === 'function' && schemas]
  return [name, async (message, context) => {
    const params = await parsed(schemas.params, { ...message.params }, (why) => failure('ProtocolError', -32602, `Invalid params for ${context ? '' : 'notification '}${name}: ${why}`))
    if (!old) return handler(params, context ?? message)
    const { sessionId, http, mcpReq } = context ?? {}
    return handler({ method: name, params }, mcpReq && { ...mcpReq, requestId: mcpReq.id, sessionId, sendRequest: mcpReq.send, sendNotification: mcpReq.notify, authInfo: http?.authInfo })
  }]
}

export class PostMessageTransport {
  onclose
  onerror
  onmessage
  sessionId
  setProtocolVersion
  constructor(eventTarget = window.parent, eventSource) {
    this.eventTarget = eventTarget
    this.messageListener = ({ source, data }) => {
      if ((!eventSource || source === eventSource) && data?.jsonrpc === '2.0') this.onmessage?.(data)
    }
  }
  async start() {
    window.addEventListener('message', this.messageListener)
  }
  async send(message) {
    this.eventTarget.postMessage(message, '*')
  }
  async close() {
    window.removeEventListener('message', this.messageListener)
    this.onclose?.()
  }
}

export class App {
  transport
  onclose
  onerror
  fallbackRequestHandler
  fallbackNotificationHandler
  #nextId = 0
  #waiting = new Map()
  #running = new Map()
  #debounced = new Set()
  #answers = {}
  #listeners = {}
  #tools
  #host
  #hello
  #options
  #initialized
  #requests = new Map([['ping', () => ({})]])
  #notifications = new Map([
    ['notifications/cancelled', ({ params }) => this.#running.get(params.requestId)?.abort(params.reason)],
    ['notifications/progress', ({ method, params }) => {
      const { progressToken, ...news } = params
      const { progress } = this.#waiting.get(progressToken) ?? {}
      if (!progress) return this.onerror?.(new Error(`Received a progress notification for an unknown token: ${JSON.stringify({ method, params: { ...news, progressToken } })}`))
      progress(news)
    }],
  ])

  constructor(appInfo, capabilities = {}, options = { autoResize: true }) {
    this.#hello = { appCapabilities: capabilities, appInfo, protocolVersion: PROTOCOL_VERSION }
    this.#options = options ?? {}
    this.#heard('hostcontextchanged')
  }

  getHostCapabilities() {
    return this.#host?.hostCapabilities
  }
  getHostVersion() {
    return this.#host?.hostInfo
  }
  getHostContext() {
    return this.#host?.hostContext
  }

  async connect(transport = new PostMessageTransport(window.parent, window.parent), options) {
    if (this.transport) throw new Error('App is already connected. Call close() before connecting again.')
    this.#initialized = false
    this.transport = transport
    const { onclose, onerror, onmessage } = transport
    transport.onclose = () => {
      try { onclose?.() } finally { this.#closed() }
    }
    transport.onerror = (error) => (onerror?.(error), this.onerror?.(error))
    transport.onmessage = (message, extra) => (onmessage?.(message, extra), this.#take(message, extra))
    try {
      await transport.start()
      this.#host = { ...(await this.request({ method: 'ui/initialize', params: this.#hello }, options)) }
      await this.notification({ method: 'ui/notifications/initialized' })
      this.#initialized = true
      if (this.#options.autoResize) this.setupSizeChangedNotifications()
    } catch (error) {
      this.close()
      throw error
    }
  }
  async close() {
    await this.transport?.close()
  }
  #closed() {
    const error = failure('SdkError', 'CONNECTION_CLOSED', 'Connection closed')
    const waiting = [...this.#waiting.values()]
    const running = [...this.#running.values()]
    this.transport = undefined
    try {
      this.onclose?.()
    } finally {
      for (const { fail } of waiting) fail(error)
      for (const answer of running) answer.abort(error)
    }
  }
  #report(what) {
    return (error) => this.onerror?.(new Error(`${what}: ${error}`))
  }

  request(request, schema, options) {
    if (!schema?.['~standard']) return this.#ask(request, schema)
    return this.#ask(request, options).then((result) => parsed(schema, result, (why) => failure('SdkError', 'INVALID_RESULT', `Invalid result for ${request.method}: ${why}`)))
  }
  #ask({ method, params }, options) {
    const { signal, maxTotalTimeout, resetTimeoutOnProgress, onprogress } = options ?? {}
    const timeout = options?.timeout ?? REQUEST_TIMEOUT_MS
    return new Promise((resolve, reject) => {
      if (!this.transport) throw new Error('Not connected')
      if (this.#options.enforceStrictCapabilities && method === 'sampling/createMessage' && !this.#host?.hostCapabilities?.sampling) throw new Error(`Host does not support sampling (required for ${method})`)
      const givenUp = () => (signal.reason?.name === 'SdkError' ? signal.reason : timedOut(String(signal.reason)))
      if (signal?.aborted) throw givenUp()
      const id = this.#nextId++
      const started = Date.now()
      const end = (settle, outcome) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.#waiting.delete(id)
        settle(outcome)
      }
      const cancel = (error, reason = error) => {
        this.transport?.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: String(reason) } }).catch(this.#report('Failed to send cancellation'))
        end(reject, error)
      }
      const onAbort = () => cancel(givenUp(), signal.reason)
      const wait = () => setTimeout(() => cancel(timedOut('Request timed out', { timeout })), timeout)
      let timer = wait()
      signal?.addEventListener('abort', onAbort)
      this.#waiting.set(id, {
        fail: (error) => end(reject, error),
        settle: ({ result, error }) => (error ? end(reject, failure('ProtocolError', error.code, error.message, error.data)) : end(resolve, result)),
        progress: onprogress && ((news) => {
          const totalElapsed = Date.now() - started
          if (resetTimeoutOnProgress) {
            if (maxTotalTimeout && totalElapsed >= maxTotalTimeout) return end(reject, timedOut('Maximum total timeout exceeded', { maxTotalTimeout, totalElapsed }))
            clearTimeout(timer)
            timer = wait()
          }
          onprogress(news)
        }),
      })
      const sent = onprogress ? { ...params, _meta: { ...params?._meta, progressToken: id } } : params
      const send = async () => this.transport.send({ jsonrpc: '2.0', id, method, ...(sent && { params: sent }) }, options)
      send().catch((error) => end(reject, error))
    })
  }
  async notification(notification, options) {
    if (!this.transport) throw failure('SdkError', 'NOT_CONNECTED', 'Not connected')
    const { method, params } = notification
    if (!params && this.#options.debouncedNotificationMethods?.includes(method)) {
      if (this.#debounced.has(method)) return
      this.#debounced.add(method)
      await null
      this.#debounced.delete(method)
    }
    await this.transport?.send({ jsonrpc: '2.0', ...notification }, options)
  }

  #take(message, extra) {
    const { id, method } = message
    if (method === undefined) {
      const waiting = this.#waiting.get(id)
      if (waiting) waiting.settle(message)
      else this.onerror?.(new Error(`Received a response for an unknown message ID: ${JSON.stringify(message)}`))
    } else if (id === undefined) Promise.resolve(message).then(this.#notifications.get(method) ?? this.fallbackNotificationHandler).catch(this.#report('Uncaught error in notification handler'))
    else this.#answer(message, this.transport, extra).catch(this.#report('Failed to send response'))
  }
  async #answer(message, transport, extra) {
    const { id, method, params } = message
    const running = new AbortController()
    this.#running.set(id, running)
    const mcpReq = { id, method, _meta: params?._meta, requestState: () => undefined, signal: running.signal, send: (...given) => this.request(...given), notify: (...given) => this.notification(...given) }
    let answer
    try {
      const handler = this.#requests.get(method) ?? this.fallbackRequestHandler
      if (!handler) throw failure('ProtocolError', -32601, 'Method not found')
      answer = { result: await handler(message, { sessionId: transport.sessionId, mcpReq, http: extra?.authInfo && { authInfo: extra.authInfo } }) }
    } catch ({ code, message: text = 'Internal error', data }) {
      answer = { error: { code: code === -32002 ? -32602 : Number.isSafeInteger(code) ? code : -32603, message: text, ...(data !== undefined && { data }) } }
    }
    if (this.#running.get(id) === running) this.#running.delete(id)
    if (!running.signal.aborted) await transport.send({ jsonrpc: '2.0', id, ...answer })
  }

  #handle(handlers, method, handler) {
    if (method.startsWith('tools/') && !this.#hello.appCapabilities.tools) throw new Error(`Client does not support tool capability (required for ${method})`)
    handlers.set(method, handler)
  }
  #claim(handlers, by, given) {
    const [method, handler] = handlerOf(given)
    if (!handler) throw new TypeError(`${by}: handler is required`)
    if (handlers.has(method)) throw new Error(`Handler for "${method}" already registered (via ${by}). Use addEventListener() to attach multiple listeners, or the on* setter for replace semantics.`)
    this.#handle(handlers, method, handler)
  }
  setRequestHandler = (...given) => this.#claim(this.#requests, 'setRequestHandler', given)
  setNotificationHandler = (...given) => this.#claim(this.#notifications, 'setNotificationHandler', given)
  removeRequestHandler = (method) => void this.#requests.delete(method)
  removeNotificationHandler = (method) => void this.#notifications.delete(method)
  sendOpenLink = this.openLink
  assertCanSetRequestHandler(method) {
    if (this.#requests.has(method)) throw new Error(`A request handler for ${method} already exists, which would be overridden`)
  }

  #misused(text, later = '') {
    if (this.#options.strict) throw new Error(text)
    console.warn(text + later)
  }
  #early(name) {
    if (!this.#initialized) this.#misused(`[ext-apps] App.${name}() called before connect() completed the ui/initialize handshake. Await app.connect() before calling this method, or move data loading to an ontoolresult handler.`, '. This will throw in a future release.')
  }
  #heard(event) {
    if (!HEARS[event]) throw new Error(`Unknown event: ${event}`)
    if (this.#listeners[event]) return this.#listeners[event]
    if (this.#initialized) this.#misused(`[ext-apps] "${event}" handler registered after connect() completed the ui/initialize handshake. The host may have already sent this notification. Register handlers before calling app.connect().`)
    this.#claim(this.#notifications, 'setNotificationHandler', [HEARS[event], ({ params = {} }) => {
      if (event === 'hostcontextchanged') this.#host = { ...this.#host, hostContext: { ...this.#host?.hostContext, ...params } }
      const { on, more } = this.#listeners[event]
      on?.(params)
      for (const listener of [...more]) listener(params)
    }])
    return (this.#listeners[event] = { on: undefined, more: [] })
  }
  addEventListener(event, listener) {
    this.#heard(event).more.push(listener)
  }
  removeEventListener(event, listener) {
    const { more = [] } = this.#listeners[event] ?? {}
    if (more.includes(listener)) more.splice(more.indexOf(listener), 1)
  }

  registerTool(name, config, callback) {
    const tools = this.#tools ?? {}
    if (tools[name]) throw new Error(`Tool ${name} is already registered`)
    const changed = () => void (this.#initialized && this.#hello.appCapabilities.tools?.listChanged && this.sendToolListChanged())
    const update = (updates) => (Object.assign(tool, updates), changed())
    const checked = (schema, value, what) => (schema ? parsed(schema, value, (why) => new Error(`Invalid ${what} for tool ${name}: ${why}`), '; ') : value)
    const tool = {
      ...config,
      enabled: true,
      enable: () => update({ enabled: true }),
      disable: () => update({ enabled: false }),
      update,
      remove: () => {
        if (tools[name] !== tool) return
        delete tools[name]
        changed()
      },
      handler: async (args, context) => {
        if (!tool.enabled) throw new Error(`Tool ${name} is disabled`)
        const result = await (config.inputSchema ? callback(await checked(tool.inputSchema, args ?? {}, 'input'), context) : callback(context))
        if (tool.outputSchema && !result.isError) result.structuredContent = await checked(tool.outputSchema, result.structuredContent, 'output')
        return result
      },
    }
    if (!this.#hello.appCapabilities.tools && !this.transport) this.#hello.appCapabilities = { ...this.#hello.appCapabilities, tools: { listChanged: true } }
    if (!this.#tools) this.#answerToolCalls()
    this.#tools = tools
    tools[name] = tool
    changed()
    return tool
  }
  #answerToolCalls() {
    const described = (schema, io) => schema['~standard'].jsonSchema[io]({ target: 'draft-2020-12' })
    this.oncalltool = async ({ name, arguments: args }, context) => {
      if (!this.#tools[name]) throw new Error(`Tool ${name} not found`)
      return this.#tools[name].handler(args, context)
    }
    this.onlisttools = async () => ({
      tools: Object.entries(this.#tools).filter(([, { enabled }]) => enabled).map(([name, { title, description, inputSchema, outputSchema, annotations, _meta }]) => ({
        name,
        title,
        description,
        inputSchema: inputSchema ? described(inputSchema, 'input') : { type: 'object', properties: {} },
        ...(outputSchema && { outputSchema: described(outputSchema, 'output') }),
        ...(annotations && { annotations }),
        ...(_meta && { _meta }),
      })),
    })
  }

  async callServerTool(params, options) {
    this.#early('callServerTool')
    if (typeof params === 'string') throw new Error(`callServerTool() expects an object as its first argument, but received a string ("${params}"). Did you mean: callServerTool({ name: "${params}", arguments: { ... } })?`)
    return this.request({ method: 'tools/call', params }, { onprogress: () => {}, resetTimeoutOnProgress: true, ...options })
  }
  async sendToolListChanged(params = {}) {
    this.#early('sendToolListChanged')
    await this.notification({ method: 'notifications/tools/list_changed', params })
  }
  setupSizeChangedNotifications() {
    const page = document.documentElement
    let measuring = false
    let told = '0x0'
    const measure = () => {
      measuring = false
      const styled = page.style.height
      page.style.height = 'max-content'
      const size = { width: Math.ceil(window.innerWidth), height: Math.ceil(page.getBoundingClientRect().height) }
      page.style.height = styled
      if (told === `${size.width}x${size.height}`) return
      told = `${size.width}x${size.height}`
      this.sendSizeChanged(size)
    }
    const resized = () => {
      if (!measuring) requestAnimationFrame(measure)
      measuring = true
    }
    resized()
    const observer = new ResizeObserver(resized)
    observer.observe(page)
    observer.observe(document.body)
    return () => observer.disconnect()
  }

  static {
    for (const [name, method] of Object.entries(ASKS)) {
      this.prototype[name] = async function (params, options) {
        this.#early(name)
        return this.request({ method, params }, options)
      }
    }
    for (const [name, method] of Object.entries(TELLS)) {
      this.prototype[name] = async function (params = {}) {
        await this.notification({ method, params })
      }
    }
    for (const event of Object.keys(HEARS)) {
      Object.defineProperty(this.prototype, `on${event}`, {
        get() {
          return this.#listeners[event]?.on
        },
        set(listener) {
          if (!listener && !this.#listeners[event]) return
          const heard = this.#heard(event)
          if (heard.on && listener) console.warn(`[MCP Apps] on${event} handler replaced. Use addEventListener("${event}", …) to add multiple listeners without replacing.`)
          heard.on = listener
        },
      })
    }
    for (const [name, method] of Object.entries(ANSWERS)) {
      Object.defineProperty(this.prototype, name, {
        get() {
          return this.#answers[name]
        },
        set(answer) {
          if (this.#answers[name] && answer) console.warn(`[MCP Apps] ${name} handler replaced. Previous handler will no longer be called.`)
          this.#answers[name] = answer
          this.#handle(this.#requests, method, ({ params = {} }, context) => {
            if (!this.#answers[name]) throw new Error(`No ${name} handler set`)
            return this.#answers[name].call(this, params, context)
          })
        },
      })
    }
  }
}
