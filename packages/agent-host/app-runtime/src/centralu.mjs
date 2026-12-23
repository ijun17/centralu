import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { BrokerError, RUN_META, callBroker, readResource, watchResource } from './broker.mjs'

const BRIDGE_TAG = '<script src="centralu:mcp-app.js"></script>'
const APP_ID = process.env.CENTRALU_MINIAPP_ID ?? process.env.CENTRALU_APP_ID ?? basename(process.cwd())
const runs = new AsyncLocalStorage()

let dataDir = process.env.CENTRALU_MINIAPP_DATA ?? process.env.CENTRALU_APP_DATA ?? null
function ensureDataDir() {
  if (!dataDir) {
    dataDir = join(tmpdir(), 'centralu-app-data', APP_ID)
    console.error(`[centralu] CENTRALU_MINIAPP_DATA is not set (running outside Centralu?) — using ${dataDir}`)
  }
  mkdirSync(dataDir, { recursive: true })
  return dataDir
}

function currentRun(what) {
  const run = runs.getStore()
  if (!run?.runId) {
    throw new BrokerError(
      `${what} can only be called while handling a tool call (inside a centralu.tool handler) — ` +
        'Centralu needs to know which call is asking.',
    )
  }
  return run
}

function textOf(result) {
  return (result?.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n')
}

function relay(run) {
  return (message) => {
    if (run.progressToken === undefined || !run.notify) return
    run.beats = (run.beats ?? 0) + 1
    run
      .notify({ method: 'notifications/progress', params: { progressToken: run.progressToken, progress: run.beats, ...(message ? { message } : {}) } })
      .catch(() => {})
  }
}

async function askBroker(what, tool, args) {
  const run = currentRun(what)
  let result
  try {
    result = await callBroker(tool, args, run.runId, run.signal, relay(run))
  } catch (e) {
    throw new BrokerError(`${what} failed: ${e.message}`)
  }
  if (result?.isError) {
    const err = new BrokerError(`${what} failed: ${textOf(result) || 'Centralu returned an error with no text'}`)
    console.error(`[centralu] ${err.message}`)
    throw err
  }
  return result
}

let busyWanted = null
let busySent = null
let busyRefused = undefined
let busyChain = Promise.resolve(true)
let busySaid = null

function sendBusy() {
  busyChain = busyChain.then(async () => {
    const want = busyWanted
    if (want === busySent) return true
    if (want === busyRefused) return false
    try {
      const r = await callBroker('busy', want === null ? { busy: false } : { busy: true, reason: want }, undefined)
      if (r?.isError) throw new Error(textOf(r))
      busySent = want
      busyRefused = undefined
      busySaid = null
      return true
    } catch (e) {
      const why = String(e?.message ?? e)
      if (why !== busySaid) console.error(`[centralu] centralu.busy: Centralu did not take it: ${why}`)
      busySaid = why
      busyRefused = want
      return false
    }
  })
  return busyChain
}

export const centralu = {
  RUN_META,
  UI_MIME: RESOURCE_MIME_TYPE,
  appId: APP_ID,
  get dataDir() {
    return ensureDataDir()
  },

  tool(server, name, config, handler) {
    if (typeof name !== 'string' || name.length === 0 || name.includes('__')) {
      throw new Error(`centralu.tool: "${name}" is not a usable tool name ("__" separates names in sessions; use "_" or "-")`)
    }
    const hasInput = config?.inputSchema !== undefined
    const run = (...a) => {
      const ctx = hasInput ? a[1] : a[0]
      const store = {
        runId: ctx?.mcpReq?._meta?.[RUN_META] ?? null,
        signal: ctx?.mcpReq?.signal,
        progressToken: ctx?.mcpReq?._meta?.progressToken,
        notice: ctx?.mcpReq?._meta?.['centralu/notice'] ?? null,
        notify: ctx?.mcpReq?.notify,
      }
      return runs.run(store, async () => {
        try {
          return await handler(...a)
        } catch (e) {
          console.error(`[${APP_ID}] tool ${name} threw:`, e)
          throw e
        }
      })
    }
    return config?._meta ? registerAppTool(server, name, config, run) : server.registerTool(name, config, run)
  },

  uiResource(server, name, uri, htmlUrl, config = {}) {
    const bridgeUrl = new URL('./mcp-app.js', import.meta.url)
    return registerAppResource(server, name, uri, { ...config, mimeType: RESOURCE_MIME_TYPE }, async () => {
      let html = await readFile(htmlUrl, 'utf8')
      if (html.includes(BRIDGE_TAG)) {
        const js = await readFile(bridgeUrl, 'utf8')
        html = html.replace(BRIDGE_TAG, () => `<script>${js.replace(/<\/script/gi, '<\\/script')}</script>`)
      }
      return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }] }
    })
  },

  async agent(task, { choices, tool } = {}) {
    if (typeof task !== 'string' || !task.trim()) throw new BrokerError('centralu.agent() needs a task')
    const r = await askBroker('centralu.agent()', 'run_agent', { task, ...(choices ? { choices } : {}), ...(tool ? { tool } : {}) })
    return r.structuredContent
  },

  async answers(mailId) {
    const r = await callBroker('answers', { mailId: String(mailId) }, undefined)
    if (r?.isError) throw new BrokerError(`centralu.answers() failed: ${textOf(r) || 'Centralu returned an error with no text'}`)
    return r.structuredContent
  },

  async archive(sessionId) {
    const r = await callBroker('archive', { sessionId: String(sessionId) }, undefined)
    if (r?.isError) throw new BrokerError(`centralu.archive() failed: ${textOf(r) || 'Centralu returned an error with no text'}`)
    return textOf(r)
  },

  async callApp(app, tool, args = {}) {
    const r = await askBroker(`centralu.callApp(${JSON.stringify(app)}, ${JSON.stringify(tool)})`, 'call_app', { app, tool, args })
    return r.structuredContent ?? textOf(r)
  },

  async host(name) {
    const what = `centralu.host(${JSON.stringify(name)})`
    const r = await callBroker('host_data', { name }, runs.getStore()?.runId ?? undefined)
    if (r?.isError) throw new BrokerError(`${what} failed: ${textOf(r) || 'Centralu returned an error with no text'}`)
    return r.structuredContent ?? JSON.parse(textOf(r))
  },

  read(uri) {
    return readResource(uri)
  },

  subscribe(uri, onChange) {
    return watchResource(uri, async () => {
      try {
        await onChange()
      } catch (e) {
        console.error(`[centralu] centralu.subscribe(${JSON.stringify(uri)}): its onChange threw:`, e)
      }
    })
  },

  busy(reason) {
    const want = reason === false || reason === null || reason === undefined ? null : String(reason).trim().slice(0, 200) || 'background work'
    busyWanted = want
    return sendBusy()
  },

  noticeAddress() {
    return runs.getStore()?.notice ?? null
  },

  async notify(address, text) {
    if (typeof address !== 'string' || !address) return false
    try {
      const r = await callBroker('notify', { to: address, text: String(text) }, undefined)
      if (r?.isError) throw new Error(textOf(r))
      return true
    } catch (e) {
      console.error(`[centralu] centralu.notify: Centralu did not take it: ${e?.message ?? e}`)
      return false
    }
  },

  async readJson(file, fallback) {
    const path = join(ensureDataDir(), file)
    let text
    try {
      text = await readFile(path, 'utf8')
    } catch (e) {
      if (e.code === 'ENOENT') return fallback
      throw e
    }
    try {
      return JSON.parse(text)
    } catch (e) {
      throw new Error(`centralu.readJson: ${path} is not valid JSON (${e.message})`)
    }
  },

  async writeJson(file, value) {
    const path = join(ensureDataDir(), file)
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`)
    await rename(tmp, path)
  },
}
