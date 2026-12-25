import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps, type MiniappRef } from './runtime.js'
import { miniappTemplateDir } from '../found/discovery.js'
import { scaffoldMiniapp } from './miniapp-template.test-helpers.js'
import { ANSWER_LIMIT, ANSWER_LIMIT_BYTES } from '../process/large-answer.js'
import { until } from './test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

useWarmProcessTable()

let root = ''
let dataRoot = ''
let projRoot = ''
let rt: Miniapps

beforeEach(() => {
  root = tempRoot('cc-app-errors-')
  dataRoot = join(root, 'data')
  projRoot = join(root, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
})

afterEach(async () => {
  await rt?.dispose()
  await removeTree(root)
})

const ref = (appId: string): MiniappRef => ({ projectId: 'p1', appId })
const SESSION = { kind: 'session' as const, sessionId: 's1' }

function make() {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, maxFailures: 5, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

function miniapp(id: string, server: string, manifest?: (m: Record<string, unknown>) => void): void {
  const dir = join(projRoot, '.centralu', 'apps', id)
  mkdirSync(dirname(dir), { recursive: true })
  scaffoldMiniapp(miniappTemplateDir(), dir, { id, name: `App ${id}`, description: id })
  writeFileSync(join(dir, 'server.mjs'), `import { McpServer, serveStdio, z, centralu } from './runtime/centralu-app-runtime.mjs'\n${server}\n`)
  if (manifest) {
    const f = join(dir, 'centralu.miniapp.json')
    const m = JSON.parse(readFileSync(f, 'utf8'))
    manifest(m)
    writeFileSync(f, JSON.stringify(m, null, 2))
  }
}
const tools = (body: string) => `serveStdio(() => {
  const server = new McpServer({ name: 'x', version: '0' }, { capabilities: { tools: {} } })
  ${body}
  return server
})`

describe('keeps recent errors per app', () => {
  it('failed to start — the reason and its stderr at the time', async () => {
    miniapp('broken', `serveStdio(() => { throw new Error('forgot to define the tools') })`)
    const r = make()
    const t0 = Date.now()
    await expect(r.tools(ref('broken'))).rejects.toThrow()
    const { latest, recent } = r.errors(ref('broken'))
    expect(recent).toHaveLength(1)
    expect(latest).toMatchObject({ kind: 'start', tool: null, args: null, runId: null })
    expect(latest!.at).toBeGreaterThanOrEqual(t0)
    expect(latest!.message).not.toContain('--- stderr')
    expect(latest!.stderr.join('\n')).toContain('forgot to define the tools')
    expect(latest!.text).toMatch(/^Mini app App broken \(p1\/broken\): the mini app could not start \(\d{4}-/)
    expect(latest!.text).toContain('stderr (last lines):')
  })

  it('threw at the top level and ended — the shape it ended in is the reason', async () => {
    miniapp('exits', `throw new Error('config.json is missing')`)
    const r = make()
    await expect(r.tools(ref('exits'))).rejects.toThrow()
    const { latest } = r.errors(ref('exits'))
    expect(latest).toMatchObject({ kind: 'start', message: 'exited before it was ready (code 1)' })
    expect(latest!.stderr.join('\n')).toContain('Error: config.json is missing')
  })

  it('a tool threw — which tool, with what arguments, and where (the stack is a line in server.mjs)', async () => {
    miniapp('thrower', tools(`centralu.tool(server, 'save', { description: 'Save', inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint: false } }, async ({ text }) => {
    throw new Error('cannot save: ' + text)
  })`))
    const r = make()
    const out = await r.call(ref('thrower'), 'save', { text: 'hello' }, SESSION)
    expect(out.status).toBe('error')
    const latest = await until(() => r.errors(ref('thrower')).latest, (b) => !!b && b.stderr.some((l) => l.includes('server.mjs:')))
    expect(latest).toMatchObject({ kind: 'tool', tool: 'save', args: '{"text":"hello"}', runId: out.runId, message: 'cannot save: hello' })
    expect(latest!.stderr.join('\n')).toContain('[thrower] tool save threw: Error: cannot save: hello')
    expect(latest!.text).toContain('Tool: save\nArguments: {"text":"hello"}')
  })

  it('died mid-call — both the tool failure and the process ending are kept, and the most recent one is the ending', async () => {
    miniapp('dies', tools(`centralu.tool(server, 'boom', { description: 'Dies', annotations: { readOnlyHint: true } }, async () => {
    console.error('about to run out of memory, pretending')
    process.exit(7)
  })`))
    const r = make()
    const out = await r.call(ref('dies'), 'boom', {}, SESSION)
    expect(out.status).toBe('error')
    const recent = await until(() => r.errors(ref('dies')).recent, (l) => l.some((b) => b.kind === 'crash'))
    const crash = recent.find((b) => b.kind === 'crash')!
    expect(crash.message).toBe('exited (code 7)')
    expect(crash.stderr).toContain('about to run out of memory, pretending')
    expect(recent.find((b) => b.kind === 'tool')).toMatchObject({ tool: 'boom' })
  })

  it('broke its connection with an over-long line and kept running — it is a crash, and its process is stopped', async () => {
    miniapp('flood', tools(`centralu.tool(server, 'flood', { description: 'Floods', annotations: { readOnlyHint: true } }, async () => {
    // Ignores the end of its input and every way out but a kill
    process.exit = () => {}
    setInterval(() => {}, 1000)
    process.stdout.write('x'.repeat(${ANSWER_LIMIT_BYTES + 1}))
    return { content: [{ type: 'text', text: 'never read' }] }
  })`))
    const r = make()
    const out = await r.call(ref('flood'), 'flood', {}, SESSION)
    expect(out.status).toBe('error')
    const recent = await until(() => r.errors(ref('flood')).recent, (l) => l.some((b) => b.kind === 'crash'))
    expect(recent.find((b) => b.kind === 'crash')!.message).toContain('its connection was closed')
    await until(() => r.list().find((a) => a.appId === 'flood')?.status, (s) => s !== 'running')
  })

  it('answered past the limit — only that call fails: one beside it, one after answers nobody waits for and later ones work in the same process, and it is no crash', async () => {
    miniapp(
      'large',
      `serveStdio(() => {
  const server = new McpServer({ name: 'x', version: '0' }, { capabilities: { tools: {}, resources: {} } })
  let letGo
  const waiting = new Promise((resolve) => (letGo = resolve))
  const text = (t) => ({ content: [{ type: 'text', text: t }] })
  const readOnly = { description: 'Reads', annotations: { readOnlyHint: true } }
  centralu.tool(server, 'large', readOnly, async () => (setImmediate(letGo), text('x'.repeat(${ANSWER_LIMIT_BYTES}))))
  centralu.tool(server, 'beside', readOnly, async () => (await waiting, text('beside')))
  centralu.tool(server, 'pid', readOnly, async () => text(String(process.pid)))
  centralu.tool(server, 'stray', readOnly, async () => {
    for (const id of [99999, 'nobody']) process.stdout.write(JSON.stringify({ result: { text: 'x'.repeat(${ANSWER_LIMIT_BYTES}) }, jsonrpc: '2.0', id }) + String.fromCharCode(10))
    return text('after the strays')
  })
  server.registerResource('page', 'ui://large/page', {}, async (uri) => ({ contents: [{ uri: uri.href, text: 'x'.repeat(${ANSWER_LIMIT_BYTES}) }] }))
  return server
})`,
    )
    const r = make()
    const pid = await r.call(ref('large'), 'pid', {}, SESSION)
    expect(pid.status).toBe('ok')
    const beside = r.call(ref('large'), 'beside', {}, SESSION)
    for (let i = 0; i < 6; i++) {
      expect(await r.call(ref('large'), 'large', {}, SESSION)).toMatchObject({
        status: 'error',
        error: `large ran, but its answer was over ${ANSWER_LIMIT}, the most one answer may hold, so the answer was dropped. Ask for less at a time.`,
      })
    }
    expect(await r.call(ref('large'), 'stray', {}, SESSION)).toMatchObject({ status: 'ok', result: { content: [{ text: 'after the strays' }] } })
    await expect(r.readResource(ref('large'), 'ui://large/page')).rejects.toThrow(`ui://large/page is over ${ANSWER_LIMIT}, the most one answer may hold.`)
    expect(await beside).toMatchObject({ status: 'ok', result: { content: [{ text: 'beside' }] } })
    expect((await r.call(ref('large'), 'pid', {}, SESSION)).result).toEqual(pid.result)
    expect(r.errors(ref('large')).recent.map((b) => b.kind)).not.toContain('crash')
  })

  it('secrets stay out of the reason, the arguments and stderr alike', async () => {
    miniapp(
      'secretive',
      tools(`centralu.tool(server, 'call_api', { description: 'Calls', inputSchema: z.object({ token: z.string() }), annotations: { readOnlyHint: true } }, async () => {
    console.error('using key ' + process.env.API_KEY)
    throw new Error('401 for key ' + process.env.API_KEY)
  })`),
      (m) => (m.secrets = ['API_KEY']),
    )
    const r = make()
    r.setSecret(ref('secretive'), 'API_KEY', 'sk-live-123456')
    await r.call(ref('secretive'), 'call_api', { token: 'sk-live-123456' }, SESSION)
    const latest = await until(() => r.errors(ref('secretive')).latest, (b) => !!b && b.stderr.some((l) => l.includes('using key')))
    expect(JSON.stringify(latest)).not.toContain('sk-live-123456')
    expect(latest!.message).toBe('401 for key [redacted:API_KEY]')
    expect(latest!.args).toBe('{"token":"[redacted:API_KEY]"}')
    expect(latest!.stderr).toContain('using key [redacted:API_KEY]')
  })

  it('a policy denial and a success are not errors — only the most recent ones are kept', async () => {
    miniapp('mixed', tools(`centralu.tool(server, 'ok', { description: 'Fine', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'fine' }] }))
  centralu.tool(server, 'screen_only', { description: 'App only', annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ['app'] } } }, async () => ({ content: [] }))
  centralu.tool(server, 'fail', { description: 'Fails', inputSchema: z.object({ n: z.number() }), annotations: { readOnlyHint: true } }, async ({ n }) => ({ content: [{ type: 'text', text: 'failure ' + n }], isError: true }))`))
    const r = make()
    expect((await r.call(ref('mixed'), 'ok', {}, SESSION)).status).toBe('ok')
    expect((await r.call(ref('mixed'), 'screen_only', {}, SESSION)).status).toBe('rejected')
    expect(r.errors(ref('mixed'))).toEqual({ latest: null, recent: [] })
    for (let n = 1; n <= 12; n++) await r.call(ref('mixed'), 'fail', { n }, SESSION)
    const { latest, recent } = r.errors(ref('mixed'))
    expect(recent).toHaveLength(10)
    expect(latest!.message).toBe('failure 12')
    expect(recent.at(-1)!.message).toBe('failure 3')
  })
})

describe('the list\'s lastErrorAt', () => {
  it('even a read-only tool throwing updates the list\'s last-error time and wakes list listeners — it does not emit "changed"', async () => {
    miniapp('reader', tools(`centralu.tool(server, 'get', { description: 'Read', annotations: { readOnlyHint: true } }, async () => {
    throw new Error('cannot read')
  })`))
    const changed: unknown[] = []
    rt = new Miniapps({
      projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
      dataRoot,
      reservedIds: [],
      emitChanged: (ref) => changed.push(ref),
      timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, maxFailures: 5, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
    })
    rt.refresh()
    await rt.tools(ref('reader'))
    const info = () => rt.list().find((a) => a.appId === 'reader')!
    expect(info().lastErrorAt).toBeUndefined()
    let heard = 0
    rt.onAppsChanged(() => void heard++)

    const out = await rt.call(ref('reader'), 'get', {}, SESSION)
    expect(out.status).toBe('error')
    await until(() => heard, (n) => n > 0)
    expect(info().lastErrorAt).toBe(rt.errors(ref('reader')).latest!.at)
    expect(changed).toEqual([])
  })
})

describe('an app that is gone takes its errors with it (#392)', () => {
  const kept = (r: Miniapps) => {
    return (r as unknown as { errorLog: { bundles: Map<string, unknown> } }).errorLog.bundles.size
  }

  it('when its folder is removed, and when its project is', async () => {
    miniapp('gone', `serveStdio(() => { throw new Error('broken on purpose') })`)
    miniapp('left', `serveStdio(() => { throw new Error('broken on purpose') })`)
    let projects = [{ id: 'p1', path: projRoot, trusted: true }]
    rt = new Miniapps({
      projects: () => projects,
      dataRoot,
      reservedIds: [],
      timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, maxFailures: 5, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
    })
    rt.refresh()
    for (const id of ['gone', 'left']) {
      await expect(rt.tools(ref(id))).rejects.toThrow()
    }
    expect(kept(rt)).toBe(2)

    rmSync(join(projRoot, '.centralu', 'apps', 'gone'), { recursive: true, force: true })
    rt.refresh()
    expect(rt.errors(ref('gone')).recent).toEqual([])
    expect(kept(rt)).toBe(1)

    projects = []
    rt.refresh()
    expect(kept(rt)).toBe(0)
  })
})

