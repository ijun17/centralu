/**
 * `centralu` — the helper every app made from the Centralu template imports.
 *
 * It lives inside the vendored runtime, not in the app's own files, so the rules it keeps (run ids,
 * screens, where data goes) are in one generated file the app author never edits.
 *
 *   centralu.tool(server, name, config, handler)   register a tool; the handler runs inside the
 *                                                  incoming call's run (id, cancel signal)
 *   centralu.uiResource(server, name, uri, htmlUrl) serve a screen as an MCP App resource
 *   centralu.agent(task, { choices, tool })        start a session whose work is a mail from this app (over fd 3)
 *   centralu.answers(mailId)                       the replies to a mail this app sent, and where it stands (over fd 3)
 *   centralu.callApp(app, tool, args)              call another app's tool (over fd 3)
 *   centralu.host(name)                            read Centralu data declared in uses.host (over fd 3)
 *   centralu.busy(reason) / centralu.busy(false)   keep running with nothing open while busy (uses.background)
 *   centralu.noticeAddress()                       the calling session's address, for a notice later (uses.notices)
 *   centralu.notify(address, text)                 mail that session, needing no reply, from anywhere (over fd 3)
 *   centralu.readJson / writeJson                  state files in the app's data folder
 *   centralu.dataDir                               CENTRALU_APP_DATA (outside the app folder)
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { BrokerError, RUN_META, callBroker } from './broker.mjs'

const BRIDGE_TAG = '<script src="centralu:mcp-app.js"></script>'
const APP_ID = process.env.CENTRALU_APP_ID ?? basename(process.cwd())
const runs = new AsyncLocalStorage()

/*
 * Data lives outside the app folder: project apps are committed to git, so a file written next to
 * server.mjs would be shared with the whole team. Run by hand (no CENTRALU_APP_DATA), the app gets a
 * scratch folder under the OS temp dir instead of writing into its own folder.
 */
let dataDir = process.env.CENTRALU_APP_DATA ?? null
function ensureDataDir() {
  if (!dataDir) {
    dataDir = join(tmpdir(), 'centralu-app-data', APP_ID)
    console.error(`[centralu] CENTRALU_APP_DATA is not set (running outside Centralu?) — using ${dataDir}`)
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

/**
 * While a broker call waits (an agent run takes minutes), Centralu keeps it alive with progress
 * notifications. The same beat is passed up on the tool call this app is handling, when its caller
 * sent a progress token: Centralu's call to this app has a deadline of its own, and without the beat
 * it would give up on this app while the agent is still working.
 */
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
    // stderr is what the person (and the builder) sees when something goes wrong
    console.error(`[centralu] ${err.message}`)
    throw err
  }
  return result
}

/*
 * The busy state as last asked, and the chain of reports to Centralu: each waits for the one before, so Centralu hears
 * them in the order they were made, and the last word wins. A refusal is said once on stderr, and the same report is
 * not sent again after it (an older Centralu refuses every one): only a change is.
 */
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

  /**
   * Registers a tool. Same arguments as `server.registerTool`. Tools with a screen put
   * `_meta.ui.resourceUri` in the config; tools without one are plain MCP tools.
   * A handler that throws is logged to stderr with its stack, then reported to the caller.
   */
  tool(server, name, config, handler) {
    if (typeof name !== 'string' || name.length === 0 || name.includes('__')) {
      throw new Error(`centralu.tool: "${name}" is not a usable tool name ("__" separates names in sessions; use "_" or "-")`)
    }
    const hasInput = config?.inputSchema !== undefined
    const run = (...a) => {
      // with an input schema the SDK calls (args, ctx); without one it calls (ctx)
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
    // registerAppTool reads config._meta.ui and throws on a tool without _meta (S-6 agent run)
    return config?._meta ? registerAppTool(server, name, config, run) : server.registerTool(name, config, run)
  },

  /**
   * Serves `htmlUrl` (e.g. `new URL('./ui/index.html', import.meta.url)`) as the screen `uri`.
   * The file is read on every request, so edits to the screen show without a restart. Where the page
   * has `<script src="centralu:mcp-app.js"></script>`, the vendored MCP App bridge is inlined.
   */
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

  /**
   * Starts a session of the person's agent under this app, whose work is `task`: a mail from this app that needs a reply,
   * with `choices` (a list of sentences) when the answer is one of them. Returns at once with `{ sessionId, mailId }`; the
   * session's reply to that mail is its answer, read with `centralu.answers(mailId)`. The session is archived by this app's
   * code (`centralu.archive(sessionId)`) or the person, never by Centralu. `tool` picks an agent by name ("claude", "codex") when the manifest lists it in
   * "uses": { "agent": [...] }; without it, the person's default agent. The manifest must declare "uses": { "agent": true }
   * (or the list). Only inside a tool handler. Throws a CentraluError that says what Centralu answered.
   */
  async agent(task, { choices, tool } = {}) {
    if (typeof task !== 'string' || !task.trim()) throw new BrokerError('centralu.agent() needs a task')
    const r = await askBroker('centralu.agent()', 'run_agent', { task, ...(choices ? { choices } : {}), ...(tool ? { tool } : {}) })
    return r.structuredContent
  },

  /**
   * The answers to mail `mailId` this app sent (`centralu.agent`), oldest first, and where it stands: `state` is "waiting",
   * "answered", or "handled" (closed without a reply: `why` is "receiver" when the session marked it handled, "reminders"
   * after two reminders went unanswered, or how the session stopped: "person", "error" with `error`, "limit", "archived",
   * "deleted", "stoppedBy" another session). Each answer is `{ id, text, at }`, with `choice: { n, text }` when it picked
   * one of the mail's choices (`n` 0 on an older stored answer: none of them). Callable anywhere, a timer included. Throws a CentraluError when it is not this app's.
   */
  async answers(mailId) {
    const r = await callBroker('answers', { mailId: String(mailId) }, undefined)
    if (r?.isError) throw new BrokerError(`centralu.answers() failed: ${textOf(r) || 'Centralu returned an error with no text'}`)
    return r.structuredContent
  },

  /**
   * Archives session `sessionId` this app started (`centralu.agent`), once its work is done: it leaves the person's lists and
   * stays readable in the session archive. One the person starred stays, and one already archived answers so. Needs
   * "uses": { "agent": … } in the manifest. Callable anywhere, a timer included. Returns what Centralu answered; throws a
   * CentraluError when it is refused (not a session this app started, or starred).
   */
  async archive(sessionId) {
    const r = await callBroker('archive', { sessionId: String(sessionId) }, undefined)
    if (r?.isError) throw new BrokerError(`centralu.archive() failed: ${textOf(r) || 'Centralu returned an error with no text'}`)
    return textOf(r)
  },

  /**
   * Calls a tool of another app this app declared in `uses.apps`, and returns its structured content
   * or its text. Only the other app's tools open to agents (visibility `model`). A project app finds
   * the app in its own project first, then in the person's user folder; a user-folder app only in the
   * user folder. Only inside a tool handler.
   */
  async callApp(app, tool, args = {}) {
    const r = await askBroker(`centralu.callApp(${JSON.stringify(app)}, ${JSON.stringify(tool)})`, 'call_app', { app, tool, args })
    return r.structuredContent ?? textOf(r)
  },

  /**
   * Reads one piece of Centralu's own data, by name, as JSON. The names are a closed list:
   * "sessions.list" (this project's sessions, or all of them for a user-folder app: the names shown in
   * the sidebar and their states, never the conversations) and "git.status" (this project's branch and changed files; project apps
   * only). Declare each one in "uses": { "host": [...] }. Only inside a tool handler.
   */
  async host(name) {
    const r = await askBroker(`centralu.host(${JSON.stringify(name)})`, 'host_data', { name })
    return r.structuredContent ?? JSON.parse(textOf(r))
  },

  /**
   * Says this app is busy with background work (`reason`, what it is doing, shown on the app's row as "Running:
   * <reason>"), or no longer (`false`), so Centralu keeps its process running meanwhile with no view open and no call:
   * otherwise an app is stopped after 5 minutes of that. The manifest must declare it: "uses": { "background": "what
   * the app does in the background" }. Callable anywhere, a timer included (unlike the helpers above); saying the
   * same thing again sends nothing. Resolves true once Centralu took it, false when it did not (said on stderr once):
   * no declaration, an older Centralu, or running outside Centralu. Hold it only while there is work: the person sees
   * it and can stop the app, and a process that holds forever is what the idle rule exists to prevent.
   */
  busy(reason) {
    const want = reason === false || reason === null || reason === undefined ? null : String(reason).trim().slice(0, 200) || 'background work'
    busyWanted = want
    return sendBusy()
  },

  /**
   * The address of the session whose call this is, for a notice later (`centralu.notify`), or null: the call did not
   * come from a session (a view, or no Centralu), or the manifest does not declare "uses": { "notices": true }. Only
   * inside a tool handler; keep it with the work it belongs to. It names that session for this app only.
   */
  noticeAddress() {
    return runs.getStore()?.notice ?? null
  },

  /**
   * Mails `text` to the session `address` names (from `centralu.noticeAddress()`), as a mail from this app that needs no
   * reply: the agent reads it as this app's words, and an idle session wakes. Callable anywhere, a timer included. Resolves
   * true once sent, false when Centralu did not take it, said on stderr: the session is gone, no declaration, or an older
   * Centralu.
   */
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

  /** Reads `<data folder>/<file>` as JSON, or `fallback` if the file does not exist yet. */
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

  /** Writes `value` as JSON to `<data folder>/<file>` — whole or not at all (write, then rename). */
  async writeJson(file, value) {
    const path = join(ensureDataDir(), file)
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`)
    await rename(tmp, path)
  },
}
