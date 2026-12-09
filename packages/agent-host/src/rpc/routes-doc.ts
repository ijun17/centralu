import type { Route } from '../links/routes.js'
import { generatedFrom } from './method-rights-doc.js'

/**
 * docs/generated/routes.md: how each RPC method reaches a linked machine, read off the declarations' routes (rpc.ts `ROUTES`).
 * Written by `pnpm docs:routes`; a test fails while the committed file and the routes disagree, so a route changed shows in a
 * review as a change of this document
 */
const KINDS: readonly { kind: Route['kind']; says: string }[] = [
  { kind: 'hub', says: "the hub's own host, whatever the parameters say" },
  { kind: 'internal', says: "the hub's own agents' callbacks, never across a link" },
  { kind: 'session', says: 'the machine named by the prefix of `sessionId`' },
  { kind: 'project', says: "the machine named by the prefix of `projectId`; no project: the hub's" },
  { kind: 'terminal', says: 'the machine named by the prefix of `terminalId`' },
  { kind: 'machine', says: 'the machine the optional `machine` parameter names, the hub when absent' },
  { kind: 'merge', says: 'every reachable machine, combined by the router' },
  { kind: 'view', says: "an app view's call, named by several ids: the machine any names; ids of two machines, or of a machine and the hub, are refused" },
  { kind: 'noRemote', says: "as `session` or `project`, and refused for a remote one: the answer is a path for this computer's OS" },
  { kind: 'chain', says: "the machine named by the prefix of `id` when a mail id follows it; the hub's own otherwise" },
]

const code = (s: string) => `\`${s}\``

/** What a route adds to its kind: the ids it reads, and what it rewrites */
function details(r: Route): string[] {
  const out: string[] = []
  if (r.kind === 'project' && r.key !== undefined) out.push(`by ${code(r.key)}`)
  if (r.kind === 'noRemote') out.push(`by ${code(r.key)}`, ...(r.refuse ? ['answered here for a remote one'] : []))
  if (r.kind === 'view') out.push(`by ${r.keys.map(code).join(', ')}`)
  if ((r.kind === 'project' || r.kind === 'view') && r.orMachine) out.push('by `machine` when there is no project')
  if (r.kind === 'machine' && r.sharesAccount) out.push("a tool on the hub's account reads its limits on the hub")
  if ('params' in r && r.params) out.push('parameters rewritten')
  if ('result' in r && r.result) out.push('answer rewritten')
  return out
}

export function renderRoutesDoc(routes: ReadonlyMap<string, Route>): string {
  const rows = [...routes].sort(([a], [b]) => a.localeCompare(b))
  const out: string[] = [
    '# How each method reaches a linked machine',
    '',
    generatedFrom('docs:routes'),
    'The router that reads it is in [plans/remote-hub.md](../plans/remote-hub.md) §5; "answer rewritten" turns a machine\'s ids into the hub\'s terms.',
    '',
  ]
  for (const k of KINDS) {
    const of = rows.filter(([, r]) => r.kind === k.kind)
    if (of.length === 0) continue
    out.push(`## ${k.kind}`, '', `Goes to ${k.says}.`, '')
    for (const [m, r] of of) {
      const more = details(r)
      out.push(`- ${code(m)}${more.length ? `: ${more.join('; ')}` : ''}`)
    }
    out.push('')
  }
  return out.join('\n')
}
