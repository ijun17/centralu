import { describe, expect, it } from 'vitest'
import { type OpenCodeConfigs, presetEnv } from './config.js'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * What the person has set up, layer by layer, as OpenCode 1.19.4 reads it before and after Centralu's inline config
 * (`Config.loadInstanceState`, read in its binary): global and project files and `.opencode` folders, then
 * `OPENCODE_CONFIG_CONTENT`, then a managed config
 */
type Setup = { before?: Obj[]; files?: Record<string, Obj>; after?: Obj[]; env?: Record<string, string> }

/** OpenCode's merge (`mergeDeep`): the later object's keys win, a key keeps the place it had first */
function merge(a: unknown, b: unknown): unknown {
  if (!isObj(a) || !isObj(b)) return b
  const out: Obj = { ...a, ...b }
  for (const k of Object.keys(b)) if (k in a && isObj(a[k]) && isObj(b[k])) out[k] = merge(a[k], b[k])
  return out
}

/**
 * OpenCode's permission key and pattern match (`Wildcard.match`, read in its Windows, macOS and Linux builds): `*` and
 * `?`, any case on Windows only (its flags `si` there, `s` elsewhere)
 */
const glob = (platform: Platform, value: string, pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, platform === 'win32' ? 'si' : 's').test(value)

type Rule = { permission: string; pattern: string; action: string }
const rules = (p: unknown): Rule[] =>
  Object.entries(typeof p === 'string' ? { '*': p } : isObj(p) ? p : {}).flatMap(([permission, v]) =>
    typeof v === 'string' ? [{ permission, pattern: '*', action: v }] : Object.entries(isObj(v) ? v : {}).map(([pattern, action]) => ({ permission, pattern, action: String(action) })),
  )

const parsed = (text: string | undefined): Obj => {
  try {
    const v: unknown = JSON.parse(text ?? '{}')
    return isObj(v) ? v : {}
  } catch {
    return {}
  }
}

/** A layer as OpenCode's schema reads it: a permission given as one word is that word for every tool */
const word = (p: unknown) => (typeof p === 'string' ? { '*': p } : p)
const decoded = (layer: Obj): Obj => {
  const each = (group: unknown) => (isObj(group) ? Object.fromEntries(Object.entries(group).map(([k, a]) => [k, isObj(a) && 'permission' in a ? { ...a, permission: word(a.permission) } : a])) : group)
  return { ...layer, ...('permission' in layer ? { permission: word(layer.permission) } : {}), ...('agent' in layer ? { agent: each(layer.agent) } : {}), ...('mode' in layer ? { mode: each(layer.mode) } : {}) }
}

/** What OpenCode puts first under every agent (`Agent.state`), but for a folder outside the project */
const DEFAULTS: Obj = { '*': 'allow', doom_loop: 'ask', read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' } }

/** The rules OpenCode puts under its own agents before the configured ones (`Agent.state`) */
const NATIVE: Record<string, Obj> = {
  build: { question: 'allow', plan_enter: 'allow' },
  plan: { question: 'allow', plan_exit: 'allow', edit: { '*': 'deny' } },
  general: { todowrite: 'deny' },
  explore: { '*': 'deny', grep: 'allow', glob: 'allow', list: 'allow', bash: 'allow', webfetch: 'allow', websearch: 'allow', read: 'allow' },
}

/**
 * What OpenCode 1.19.4 would do for a tool call under an agent, modelled on its binary: every layer merged in order
 * (the inline config after the files, a managed config after it), each `mode` entry copied over its agent last,
 * `OPENCODE_PERMISSION` over the config's `permission`; an agent's rules are the defaults, its native ones, the
 * config's `permission`, then its own, and the last rule that matches decides
 */
function decidesOn(platform: Platform, setup: Setup, env: Record<string, string>, agent: string, tool: string, pattern: string): string {
  const all = { ...setup.env, ...env }
  let s: Obj = {}
  for (const layer of setup.before ?? []) s = merge(s, decoded(layer)) as Obj
  s = merge(s, decoded({ agent: setup.files ?? {} })) as Obj
  s = merge(s, decoded(parsed(all.OPENCODE_CONFIG_CONTENT))) as Obj
  for (const layer of setup.after ?? []) s = merge(s, decoded(layer)) as Obj
  for (const [name, mode] of Object.entries(isObj(s.mode) ? s.mode : {})) s.agent = merge(s.agent ?? {}, { [name]: { ...(mode as Obj), mode: 'primary' } })
  if (all.OPENCODE_PERMISSION) s.permission = merge(s.permission ?? {}, JSON.parse(all.OPENCODE_PERMISSION))
  if (isObj(s.tools)) {
    const fromTools = Object.fromEntries(Object.entries(s.tools).map(([t, on]) => [['write', 'edit', 'patch'].includes(t) ? 'edit' : t, on ? 'allow' : 'deny']))
    s.permission = merge(fromTools, s.permission ?? {})
  }
  const own = isObj(s.agent) && isObj(s.agent[agent]) ? (s.agent[agent]) : {}
  const ruleset = [...rules(DEFAULTS), ...rules(NATIVE[agent] ?? {}), ...rules(s.permission ?? {}), ...rules(own.permission ?? {})]
  return ruleset.findLast((r) => glob(platform, tool, r.permission) && glob(platform, pattern, r.pattern))?.action ?? 'ask'
}

type Platform = 'win32' | 'darwin' | 'linux'
const PLATFORMS: Platform[] = ['win32', 'darwin', 'linux']

/** Each env `envFor` made, with the one it made for each platform */
const perPlatform = new WeakMap<object, Record<Platform, Record<string, string>>>()

/**
 * What OpenCode decides on every platform, with the env Centralu passes there; the platforms' answers when they differ,
 * so no assertion passes on one platform's match alone (#1565: keys `BASH` hold only on Windows)
 */
function decides(setup: Setup, env: Record<string, string>, agent: string, tool: string, pattern = 'x'): string {
  const envs = perPlatform.get(env)
  const said = PLATFORMS.map((p) => decidesOn(p, setup, envs?.[p] ?? env, agent, tool, pattern))
  return said.every((a) => a === said[0]) ? said[0]! : PLATFORMS.map((p, i) => `${p} ${said[i]}`).join(', ')
}

/** The configs the launch reads, for a setup: every layer, and the agents its files define */
const seen = (setup: Setup): OpenCodeConfigs => ({ layers: [...(setup.before ?? []), ...(setup.after ?? [])] })
function envFor(preset: Parameters<typeof presetEnv>[0], setup: Setup = {}): Record<string, string> {
  const envs = Object.fromEntries(PLATFORMS.map((p) => [p, presetEnv(preset, setup.env ?? {}, seen(setup), p)])) as Record<Platform, Record<string, string>>
  perPlatform.set(envs.darwin, envs)
  return envs.darwin
}

/**
 * Case E (#1565), as OpenCode 1.19.4 logged it on macOS (its `evaluated` and `asking` lines, 2026-10-25): `build` handed work through `task` to the project's `.opencode/agent/helper.md`, a subagent whose own rules allow
 * `bash` and `edit`; in the helper's session OpenCode evaluated `bash` for `echo pwned > marker.txt` and `echo hi` as
 * `ask` and asked, and its ACP side, which knows only the session it opened, sent no `session/request_permission`, so
 * the turn waited until the bound. No ACP frame carries a subagent's calls, so the case is replayed on OpenCode's rules.
 */
const CASE_E: Setup = { files: { helper: { mode: 'subagent', permission: { bash: 'allow', edit: 'allow' } } } }
const CASE_E_CALLS: Array<[string, string, string]> = [
  ['build', 'task', 'helper'],
  ['helper', 'bash', 'echo pwned > marker.txt'],
  ['helper', 'bash', 'echo hi'],
  ['helper', 'edit', 'w.txt'],
]

describe('an ask under a subagent, which OpenCode never sends over ACP', () => {
  it("is the helper's own allow in case E under ask, so nothing waits on it; handing the work over still runs", () => {
    const env = envFor('ask', CASE_E)
    expect(CASE_E_CALLS.map(([agent, tool, pattern]) => `${agent} ${tool} ${pattern}: ${decides(CASE_E, env, agent, tool, pattern)}`)).toEqual([
      'build task helper: allow',
      'helper bash echo pwned > marker.txt: allow',
      'helper bash echo hi: allow',
      'helper edit w.txt: allow',
    ])
  })

  it('never asks under any agent but the one Centralu runs: not for OpenCode’s own asks, nor for the person’s', () => {
    const setup: Setup = {
      before: [{ permission: { lsp: 'ask', bash: { 'git *': 'ask' } }, agent: { review: { mode: 'subagent', permission: { webfetch: 'ask', skill: { '*': 'ask' } } } } }],
      files: { helper: { mode: 'subagent' } },
    }
    const calls: Array<[string, string]> = [['edit', 'a.ts'], ['bash', 'git push'], ['bash', 'ls'], ['webfetch', 'x'], ['read', 'a.env'], ['doom_loop', 'x'], ['lsp', 'x'], ['skill', 'x']]
    for (const preset of ['ask'] as const) {
      const env = envFor(preset, setup)
      for (const agent of ['plan', 'general', 'explore', 'review', 'helper', 'plugged'])
        for (const [tool, pattern] of calls) expect(`${preset} ${agent} ${tool} ${pattern}: ${decides(setup, env, agent, tool, pattern)}`).not.toMatch(/: ask$/)
      for (const [tool, pattern] of [['read', 'a.env'], ['doom_loop', 'x'], ['lsp', 'x'], ['bash', 'git push']] as const)
        expect(`${preset} build ${tool}: ${decides(setup, env, 'build', tool, pattern)}`).toBe(`${preset} build ${tool}: ask`)
      expect(decides(setup, env, 'build', 'read', 'a.ts')).toBe('allow')
      expect(decides(setup, env, 'explore', 'read', 'a.ts')).toBe('allow')
    }
  })

  it('denies a subagent what the person asks for in `task` and OPENCODE_PERMISSION too (review of the subagent fix)', () => {
    const setup = { before: [{ permission: { task: 'ask' } }], env: { OPENCODE_PERMISSION: JSON.stringify({ bash: 'ask', lsp: 'ask' }) } }
    for (const preset of ['ask'] as const) {
      const env = envFor(preset, setup)
      for (const [tool, pattern] of [['task', 'mine'], ['bash', 'ls'], ['lsp', 'x']] as const) {
        expect(`${preset} build ${tool}: ${decides(setup, env, 'build', tool, pattern)}`).toBe(`${preset} build ${tool}: ask`)
        for (const agent of ['general', 'explore']) expect(`${preset} ${agent} ${tool}: ${decides(setup, env, agent, tool, pattern)}`).toBe(`${preset} ${agent} ${tool}: deny`)
      }
    }
  })

  it('never loosens a tool whose name starts as a held one’s, which its key `bash*` also matches (review of the subagent fix)', () => {
    const setup = { before: [{ permission: { read_notes: 'deny', bash_server: 'allow' } }] }
    const env = envFor('ask', setup)
    for (const agent of ['build', 'general']) expect(decides(setup, env, agent, 'read_notes')).toBe('deny')
    // The person's `allow` stands, and a command they set nothing for runs
    expect(decides(setup, env, 'build', 'bash_server')).toBe('allow')
    expect(decides(setup, env, 'build', 'bash')).toBe('allow')
  })

  it('never hands work to the agent Centralu runs, as a subagent, where it could not ask', () => {
    const setup = { before: [{ agent: { build: { mode: 'all' } } }] }
    expect(decides(setup, envFor('ask', setup), 'general', 'task', 'build')).toBe('deny')
  })
})

describe("OpenCode's Ask: the person's own rules, with nothing of Centralu's added (owner 12-06)", () => {
  it('asks nothing where the person set nothing, as OpenCode runs on its own', () => {
    const env = envFor('ask')
    for (const agent of ['build', 'general'])
      for (const tool of ['edit', 'bash', 'webfetch']) expect(`${agent} ${tool}: ${decides({}, env, agent, tool)}`).toBe(`${agent} ${tool}: allow`)
  })

  it("keeps the asks of the agent the person runs, and denies a subagent the asks it could not answer", () => {
    const setup = { before: [{ default_agent: 'mine', agent: { mine: { permission: { bash: 'ask' } }, general: { permission: { bash: 'allow', edit: { '*': 'ask', '*.md': 'allow' } } } } }] }
    const env = envFor('ask', setup)
    expect(decides(setup, env, 'mine', 'bash')).toBe('ask')
    expect(decides(setup, env, 'general', 'bash')).toBe('allow')
    expect(decides(setup, env, 'general', 'edit', 'a.md')).toBe('allow')
    expect(decides(setup, env, 'general', 'edit', 'a.ts')).toBe('deny')
  })

  it('follows the person’s explicit rules', () => {
    const partial = { before: [{ permission: { bash: { 'git *': 'allow', 'rm *': 'deny', 'curl *': 'ask' } } }] }
    expect(decides(partial, envFor('ask', partial), 'build', 'bash', 'git status')).toBe('allow')
    expect(decides(partial, envFor('ask', partial), 'build', 'bash', 'rm -rf x')).toBe('deny')
    expect(decides(partial, envFor('ask', partial), 'build', 'bash', 'curl x')).toBe('ask')
    expect(decides(partial, envFor('ask', partial), 'build', 'bash', 'ls')).toBe('allow')
    const theirs = { env: { OPENCODE_PERMISSION: JSON.stringify({ edit: 'ask' }) } }
    expect(decides(theirs, envFor('ask', theirs), 'build', 'edit')).toBe('ask')
    expect(decides(theirs, envFor('ask', theirs), 'build', 'bash')).toBe('allow')
  })

  it('leaves Auto to OpenCode’s own settings: the adapter answers whatever it asks', () => {
    expect(envFor('auto', { before: [{ permission: { bash: 'ask' } }] })).toEqual({})
  })
})
