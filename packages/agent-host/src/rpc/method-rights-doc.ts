import type { Rights } from '../transport/method-rights.js'
import { METHOD_RIGHTS } from '../rpc.js'

/**
 * docs/generated/method-rights.md: what the limited credential may call, method by method (#1405), read off
 * `METHOD_RIGHTS`. Written by `pnpm docs:rights`; a test fails while the committed file and the table disagree, so the
 * document a reviewer reads is the one the host enforces.
 */

/** The first line of a document written from the RPC declarations by `pnpm <script>` */
export const generatedFrom = (script: string) => `Generated from the RPC declarations (\`packages/agent-host/src/rpc/\`) by \`pnpm ${script}\`; do not edit by hand.`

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
    generatedFrom('docs:rights'),
    'The rule behind each class is in [security-boundaries/credentials.md](../security-boundaries/credentials.md), "Who holds full power" (#1405).',
    'The token (a window, or a hub linked to this host) calls every method.',
    '',
  ]
  const named = (m: string) => `\`${m}\``
  for (const c of CLASSES) {
    // A method that only refuses a session's credential something (`own` alone) is everyday otherwise
    const plain = rows.filter(([, r]) => r === c.name || (c.name === 'everyday' && typeof r === 'object' && r.asks === undefined)).map(([m]) => m)
    out.push(`## ${c.name}`, '', `With the limited credential: ${c.says}.`, '')
    if (c.name === 'asks') {
      const some = rows.flatMap(([m, r]) => (typeof r === 'object' && r.when !== undefined ? [[m, r.when] as const] : []))
      out.push(...plain.sort().map((m) => `- ${named(m)}`))
      out.push('', 'Asks only for some parameters (everyday otherwise):', '')
      out.push(...some.sort(([a], [b]) => a.localeCompare(b)).map(([m, when]) => `- ${named(m)}, when ${when}`))
    } else {
      out.push(...plain.sort().map((m) => `- ${named(m)}`))
    }
    out.push('')
  }
  const own = rows.flatMap(([m, r]) => (typeof r === 'object' && r.own ? [[m, r.own.when] as const] : []))
  out.push('## own', '', "Refused to a session's credential, whatever its class above says:", '')
  out.push(...own.sort(([a], [b]) => a.localeCompare(b)).map(([m, when]) => `- ${named(m)}, when ${when}`), '')
  return out.join('\n')
}
