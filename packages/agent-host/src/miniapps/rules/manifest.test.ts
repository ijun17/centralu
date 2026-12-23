import { describe, expect, it } from 'vitest'
import { MANIFEST_VERSION, miniappIdRefusal, parseManifest, toolNameError } from './manifest.js'

const MINIAPP_ID_SHAPE = `a mini app id is lowercase letters, digits and hyphens (up to 32), starting with a letter or digit, with no underscores ("__" separates names in a session's tool names)`

const base = {
  manifestVersion: MANIFEST_VERSION,
  id: 'resource-search',
  name: 'Resource search',
  version: '0.1.0',
  description: 'Finds resources',
  server: { command: 'node', args: ['server.mjs'] },
  uses: {},
}
const parse = (over: Record<string, unknown>) => parseManifest(JSON.stringify({ ...base, ...over }))

describe('manifest', () => {
  it('reads a valid manifest — a missing optional field gets its default', () => {
    const r = parseManifest(JSON.stringify({ ...base, uses: undefined, server: { command: 'node' } }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.manifest.server.args).toEqual([])
    expect(r.manifest.uses).toEqual({})
    expect(r.warnings).toEqual([])
  })

  it('id follows the naming rule from #93 exactly — rejects underscores, uppercase, and reserved words', () => {
    for (const id of ['has_underscore', 'Upper', 'centralu-x', 'centralu', '-leading', 'a'.repeat(33)]) {
      const r = parse({ id })
      expect(r.ok, id).toBe(false)
      if (!r.ok) expect(r.error).toMatch(/^id: /)
    }
    expect(parse({ id: 'a-1' }).ok).toBe(true)
  })

  it('unknown fields produce only a warning (top level, server and uses; csp is one)', () => {
    const r = parse({
      futureField: 1,
      server: { command: 'node', args: [], cwd: 'x' },
      uses: { agent: true, clipboard: true },
      csp: { connectDomains: ['https://api.example.com'], scriptDomains: [] },
    })
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([
      'unknown field, ignored: futureField',
      'unknown field, ignored: csp',
      'unknown field, ignored: server.cwd',
      'unknown field, ignored: uses.clipboard',
    ])
  })

  it('states a missing required field and a wrong type together with the field name', () => {
    const r = parseManifest(JSON.stringify({ ...base, name: undefined, version: 3 }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('name: missing')
    expect(r.error).toMatch(/version: (?!missing)/)
  })

  it('refuses to read an unknown manifestVersion — so a field whose meaning changed is never run with its old meaning', () => {
    const r = parse({ manifestVersion: MANIFEST_VERSION + 1 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('update Centralu')
  })

  it('home follows the tool naming rule (`__` is forbidden)', () => {
    expect(parse({ home: 'open' }).ok).toBe(true)
    const r = parse({ home: 'open__panel' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/^home: .*__/)
  })

  it('a secret name is an environment variable name, and cannot take a name reserved for Centralu or the host', () => {
    expect(parse({ secrets: ['GITHUB_TOKEN'] }).ok).toBe(true)
    for (const s of ['lower', 'CENTRALU_APP_DATA', 'CC_HOST_TOKEN', '1ABC']) {
      expect(parse({ secrets: [s] }).ok, s).toBe(false)
    }
  })

  it('view.origin defaults to opaque, can be requested as app, and an unknown value is rejected', () => {
    const none = parse({})
    expect(none.ok && none.manifest.view).toBeUndefined()
    const empty = parse({ view: {} })
    expect(empty.ok && empty.manifest.view).toEqual({ origin: 'opaque' })
    const app = parse({ view: { origin: 'app' } })
    expect(app.ok && app.manifest.view).toEqual({ origin: 'app' })
    for (const origin of ['per-app', 'App', true, null]) {
      const r = parse({ view: { origin } })
      expect(r.ok, String(origin)).toBe(false)
      if (!r.ok) expect(r.error).toMatch(/^view\.origin: /)
    }
    const extra = parse({ view: { origin: 'app', pinned: true } })
    expect(extra.ok).toBe(true)
    expect(extra.warnings).toEqual(['unknown field, ignored: view.pinned'])
  })

  it('view.span is the panel span the app recommends: kept when whole and in bounds, clamped or ignored with a warning otherwise', () => {
    const ok = parse({ view: { span: { cols: 2, rows: 1 } } })
    expect(ok.ok && ok.manifest.view).toEqual({ origin: 'opaque', span: { cols: 2, rows: 1 } })
    expect(ok.warnings).toEqual([])
    expect(parse({}).ok && (parse({}) as { manifest: { view?: unknown } }).manifest.view).toBeUndefined()

    const big = parse({ view: { span: { cols: 9, rows: 0 } } })
    expect(big.ok && big.manifest.view?.span).toEqual({ cols: 4, rows: 1 })
    expect(big.warnings).toEqual(['view.span: each side is 1 to 4 cells — read as 4 × 1'])

    for (const span of [{ cols: 2 }, { cols: 1.5, rows: 1 }, '2x1', [2, 1], null, { cols: '2', rows: 1 }]) {
      const r = parse({ view: { span } })
      expect(r.ok, JSON.stringify(span)).toBe(true)
      expect(r.ok && r.manifest.view?.span, JSON.stringify(span)).toBeUndefined()
      expect(r.warnings.some((w) => w.startsWith('view.span: not a span, ignored')), JSON.stringify(span)).toBe(true)
    }
    const extra = parse({ view: { span: { cols: 2, rows: 1, wide: true } } })
    expect(extra.warnings).toEqual(['unknown field, ignored: view.span.wide'])
  })

  it('icon is a file name: anything else is ignored with a warning, and the manifest stays valid', () => {
    const ok = parse({ icon: 'art/icon.png' })
    expect(ok.ok && ok.manifest.icon).toBe('art/icon.png')
    expect(ok.warnings).toEqual([])
    for (const icon of [5, '', '  ', null, { src: 'icon.png' }]) {
      const r = parse({ icon })
      expect(r.ok && r.manifest.icon === undefined, JSON.stringify(icon)).toBe(true)
      expect(r.warnings, JSON.stringify(icon)).toEqual(['icon: not a file name, ignored — write the path of an image in this folder, like "icon.png"'])
    }
  })

  it('uses.agent is either true or a list of tool names', () => {
    expect(parse({ uses: { agent: true } }).ok).toBe(true)
    expect(parse({ uses: { agent: ['claude', 'codex'] } }).ok).toBe(true)
    const bad = parse({ uses: { agent: ['Claude Code'] } })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('not the shape of an agent tool name')
  })

  it('uses.host is a closed list — an unknown name only warns (asking for it is refused), a malformed name is an error', () => {
    const known = parse({ uses: { host: ['sessions.list', 'git.status'] } })
    expect(known).toMatchObject({ ok: true, warnings: [] })
    const unknown = parse({ uses: { host: ['git.stat'] } })
    expect(unknown.ok).toBe(true)
    expect(unknown.warnings).toEqual(['uses.host: Centralu has no capability "git.stat" — it can give: sessions.list, git.status, sessions.transcript (asking for it is refused)'])
    expect(parse({ uses: { host: ['Git Status'] } }).ok).toBe(false)
  })

  it('uses.hooks names a tool for each hook point — an unknown point only warns, a malformed tool name is an error', () => {
    const hooks = { 'session.start': 'on_start', 'turn.start': 'on_turn', compact: 'on_compact' }
    const known = parse({ uses: { hooks } })
    expect(known).toMatchObject({ ok: true, warnings: [], manifest: { uses: { hooks } } })
    const unknown = parse({ uses: { hooks: { 'turn.end': 'on_end' } } })
    expect(unknown.ok).toBe(true)
    expect(unknown.warnings).toEqual(['uses.hooks: Centralu has no hook point "turn.end", ignored — it has: session.start, turn.start, compact'])
    expect(parse({ uses: { hooks: { compact: 'on__compact' } } }).ok).toBe(false)
  })

  it.each(['miniapps', 'apps'])('an id in uses.%s follows the same naming rule', (field) => {
    expect(parse({ uses: { [field]: ['other-app'] } }).ok).toBe(true)
    expect(parse({ uses: { [field]: ['Other_App'] } }).ok).toBe(false)
  })

  it('reads the older uses.apps, and uses.miniapps in its place when both are there, without a warning', () => {
    const listed = (uses: Record<string, unknown>) => {
      const r = parse({ uses })
      return r.ok && [r.manifest.uses, r.warnings]
    }
    expect(listed({ miniapps: ['board'] })).toEqual([{ apps: ['board'] }, []])
    expect(listed({ apps: ['board'] })).toEqual([{ apps: ['board'] }, []])
    expect(listed({ miniapps: ['board'], apps: ['notes'] })).toEqual([{ apps: ['board'] }, []])
  })

  it('states the reason when the input is not JSON or not an object', () => {
    const a = parseManifest('{ nope')
    expect(a.ok).toBe(false)
    if (!a.ok) expect(a.error).toContain('is not JSON')
    const b = parseManifest('[]')
    expect(b.ok).toBe(false)
  })

  it('names both versions for an older or newer manifestVersion, and the field for a missing or mistyped one', () => {
    for (const v of [0, MANIFEST_VERSION + 1]) {
      const r = parse({ manifestVersion: v })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain(`this Centralu reads manifestVersion ${MANIFEST_VERSION} only (got ${v})`)
    }
    const { manifestVersion: _dropped, ...without } = base
    for (const r of [parseManifest(JSON.stringify(without)), parse({ manifestVersion: String(MANIFEST_VERSION) })]) {
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain('manifestVersion')
    }
  })

  it('names the file for JSON that is not an object, whatever it is', () => {
    for (const text of ['[]', 'null', '3', '"centralu"', 'true']) {
      expect(parseManifest(text)).toEqual({ ok: false, error: 'centralu.miniapp.json must be a JSON object', warnings: [] })
    }
  })
})

describe('tool naming rule', () => {
  it('rejects `__` and accepts everything else', () => {
    expect(toolNameError('get_state')).toBeNull()
    expect(toolNameError('a__b')).toMatch(/__/)
    expect(toolNameError('')).not.toBeNull()
  })
})

describe('the refusal of an app id (#2173)', () => {
  it('words the shape, the centralu prefix and a reserved id once, with the id', () => {
    expect(miniappIdRefusal('notes', ['control'])).toBeNull()
    expect(miniappIdRefusal('bad_id', [])).toBe(`"bad_id" cannot be a mini app id: ${MINIAPP_ID_SHAPE}. Pick another.`)
    expect(miniappIdRefusal('centralu-x', [])).toBe('"centralu-x" cannot be a mini app id: ids starting with "centralu" belong to Centralu itself. Pick another.')
    expect(miniappIdRefusal('control', ['control'])).toBe('"control" is reserved. Pick another mini app id.')
  })

  it('refuses the app- prefix only for a name that is being made', () => {
    expect(miniappIdRefusal('app-store', [])).toBeNull()
    expect(miniappIdRefusal('app-store', [], { newName: true })).toBe('"app-store" cannot be a mini app id: ids starting with "app-" are how mini apps attach to sessions. Pick another.')
  })

  it('is the wording a manifest’s id is refused with', () => {
    const r = parse({ id: 'bad_id' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain(`"bad_id" cannot be a mini app id: ${MINIAPP_ID_SHAPE}. Pick another.`)
  })
})
