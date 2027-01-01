import type { Rights } from '../transport/method-rights.js'
import { METHOD_RIGHTS } from '../rpc.js'

const CLASSES: readonly { name: Exclude<Rights, object>; says: string }[] = [
  { name: 'everyday', says: 'runs' },
  { name: 'asks', says: "waits for the person's card in the window and runs once allowed; refused at once when no window that shows the card is attached" },
  { name: 'window', says: "refused, never a card: the person's own answers and the window's own state" },
  { name: 'link', says: 'refused: a hub linked to this host calls it, with the token' },
  { name: 'bridge', says: "refused: a session's own tool channel, which a Codex bridge reaches with its own credential" },
]

export function renderMethodRightsDoc(): string {
  const rows: [string, Rights][] = [...METHOD_RIGHTS]
  const out: string[] = [
    '# What the limited credential may call',
    '',
    'Generated from the RPC declarations (`packages/agent-host/src/rpc/`) by `pnpm docs:rights`; do not edit by hand.',
    'The rules behind the classes are in [security.md](../security.md) §3.1, §3.2 and §4.2 (#1405).',
    'The token (a window, or a hub linked to this host) calls every method.',
    '',
  ]
  const named = (m: string) => `\`${m}\``
  for (const c of CLASSES) {
    const plain = rows.filter(([, r]) => r === c.name || (c.name === 'everyday' && typeof r === 'object' && r.asks === undefined && r.window === undefined)).map(([m]) => m)
    out.push(`## ${c.name}`, '', `With the limited credential: ${c.says}.`, '')
    if (c.name === 'asks') {
      const some = rows.flatMap(([m, r]) => (typeof r === 'object' && r.when !== undefined ? [[m, r.when] as const] : []))
      out.push(...plain.sort().map((m) => `- ${named(m)}`))
      out.push('', 'Asks only for some parameters (everyday otherwise):', '')
      out.push(...some.sort(([a], [b]) => a.localeCompare(b)).map(([m, when]) => `- ${named(m)}, when ${when}`))
    } else {
      out.push(...plain.sort().map((m) => `- ${named(m)}`))
    }
    if (c.name === 'window') {
      const some = rows.flatMap(([m, r]) => (typeof r === 'object' && r.window ? [`- ${named(m)}, when ${r.window.when}`] : []))
      out.push('', 'Refused only for some parameters (everyday otherwise):', '', ...some.sort())
    }
    out.push('')
  }
  const own = rows.flatMap(([m, r]) => (typeof r === 'object' && r.own ? [[m, r.own.when] as const] : []))
  out.push('## own', '', "Refused to a session's credential, whatever its class above says:", '')
  out.push(...own.sort(([a], [b]) => a.localeCompare(b)).map(([m, when]) => `- ${named(m)}, when ${when}`), '')
  return out.join('\n')
}
