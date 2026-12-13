import type { PermissionPreset } from '@cc/protocol'
import { asObj, isObj, jsonObject, type Obj } from '../../kernel/json-value.js'
import { HOST_PLATFORM, openCodeMatchesAnyCase, type Platform } from '../../os.js'

export type OpenCodeConfigs = { layers: Obj[] }

export const NO_CONFIGS: OpenCodeConfigs = { layers: [] }

export function presetEnv(preset: PermissionPreset, env: Readonly<Record<string, string | undefined>>, configs: OpenCodeConfigs, platform: Platform = HOST_PLATFORM): Record<string, string> {
  if (preset === 'auto') return {}
  const theirs = jsonObject(env.OPENCODE_CONFIG_CONTENT ?? '')
  const all = [...configs.layers, theirs, ...(env.OPENCODE_PERMISSION === undefined ? [] : [{ permission: jsonObject(env.OPENCODE_PERMISSION) }])]
  return holdEnv(theirs, all, matcher(platform))
}

const NATIVE_AGENTS = ['build', 'plan', 'general', 'explore']

const DEFAULT_ASKS: Record<string, Rules> = {
  read: [['*', 'allow'], ['*.env', 'ask'], ['*.env.*', 'ask'], ['*.env.example', 'allow']],
  doom_loop: [['*', 'ask']],
}

type Rules = Array<[string, string]>

function holdEnv(theirs: Obj, all: Obj[], matches: Match): Record<string, string> {
  const named = (group: 'agent' | 'mode') => all.flatMap((c) => Object.keys(asObj(c[group])))
  const modes = new Set(named('mode'))
  const configured = [...new Set([...named('agent'), ...modes])]
  const primary = [...all].reverse().map((c) => c.default_agent).find((a): a is string => typeof a === 'string') ?? 'build'
  const entered = [...new Set([primary, ...NATIVE_AGENTS, ...configured])]
  const globalLevel = level(all)
  const levelOf = (name: string) => level([...all.map((c) => asObj(asObj(c.agent)[name])), ...all.map((c) => asObj(asObj(c.mode)[name]))])
  const rulesFor = (levels: Obj[], asks: boolean) => ({ ...ownRules(levels, asks, matches), ...taskRules(levels, primary, asks, matches) })
  const globalRules = rulesFor([globalLevel], false)
  const entries = (group: 'agent' | 'mode', names: string[]) =>
    Object.fromEntries(
      names.map((name) => {
        const entry = asObj(asObj(theirs[group])[name])
        return [name, { ...entry, permission: withRules(entry.permission, rulesFor([globalLevel, levelOf(name)], name === primary)) }]
      }),
    )
  const config = {
    ...theirs,
    permission: withRules(theirs.permission, globalRules),
    agent: { ...asObj(theirs.agent), ...entries('agent', entered.filter((n) => !modes.has(n))) },
    ...(entered.some((n) => modes.has(n)) ? { mode: { ...asObj(theirs.mode), ...entries('mode', entered.filter((n) => modes.has(n))) } } : {}),
  }
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }
}

function ownRules(levels: Obj[], asks: boolean, matches: Match): Obj {
  const askedHere = levels.flatMap((l) => Object.entries(l).filter(([key, v]) => !/[*?]/.test(key) && key !== 'task' && rulesOfValue(v).some(([, a]) => a === 'ask')).map(([key]) => key))
  const tools = [...new Set([...Object.keys(DEFAULT_ASKS), ...askedHere])]
  return Object.fromEntries(
    tools.flatMap((tool) => {
      const theirs = levels.flatMap((l) => toolRules(l, tool, matches))
      const rules = [...(DEFAULT_ASKS[tool] ?? []), ...theirs]
      const ordered = Object.entries(inOrder(rules))
      const first = ordered.findIndex(([, a]) => a === 'ask')
      if (first < 0) return []
      const fromAsk = ordered.slice(first)
      return [[ownKey(tool), Object.fromEntries(asks ? fromAsk : fromAsk.map(([p, a]) => [p, a === 'ask' ? 'deny' : a]))]]
    }),
  )
}

function taskRules(levels: Obj[], primary: string, asks: boolean, matches: Match): Obj {
  const theirs = levels.flatMap((l) => toolRules(l, 'task', matches))
  const rules: Rules = [...theirs, [primary, 'deny'], ...theirs.filter(([, a]) => a === 'deny')]
  return { [ownKey('task')]: inOrder(asks ? rules : rules.map(([p, a]) => [p, a === 'ask' ? 'deny' : a])) }
}

const ownKey = (tool: string) => `${tool}*`

const withRules = (p: unknown, rules: Obj): Obj => ({ ...Object.fromEntries(Object.entries(permissionOf(p)).filter(([k]) => !(k in rules))), ...rules })

const permissionOf = (p: unknown): Obj => (typeof p === 'string' ? { '*': p } : asObj(p))

function merge(a: unknown, b: unknown): unknown {
  if (!isObj(a) || !isObj(b)) return b
  const out: Obj = { ...a, ...b }
  for (const k of Object.keys(b)) if (k in a && isObj(a[k]) && isObj(b[k])) out[k] = merge(a[k], b[k])
  return out
}

function level(cs: Obj[]): Obj {
  const tools = cs.map((c) => c.tools).filter(isObj).reduce<unknown>(merge, {})
  const fromTools = Object.fromEntries(Object.entries(asObj(tools)).map(([t, on]) => [['write', 'patch'].includes(t) ? 'edit' : t, on ? 'allow' : 'deny']))
  const permission = cs.flatMap((c) => (c.permission === undefined ? [] : [permissionOf(c.permission)])).reduce<unknown>(merge, {})
  return asObj(merge(fromTools, permission))
}

const rulesOfValue = (v: unknown): Rules =>
  typeof v === 'string' ? [['*', v]] : Object.entries(asObj(v)).flatMap(([p, a]): Rules => (typeof a === 'string' ? [[p, a]] : []))

const toolRules = (l: Obj, tool: string, matches: Match): Rules => Object.entries(l).filter(([key]) => matches(tool, key)).flatMap(([, v]) => rulesOfValue(v))

function inOrder(rules: Rules): Obj {
  const out = new Map<string, string>()
  for (const [pattern, action] of rules) {
    if (pattern === '*') out.clear()
    out.delete(pattern)
    out.set(pattern, action)
  }
  return Object.fromEntries(out)
}

type Match = (value: string, pattern: string) => boolean

function matcher(platform: Platform): Match {
  const flags = openCodeMatchesAnyCase(platform) ? 'si' : 's'
  return (value, pattern) => {
    const re = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    return new RegExp(`^${re.endsWith(' .*') ? `${re.slice(0, -3)}( .*)?` : re}$`, flags).test(value)
  }
}
