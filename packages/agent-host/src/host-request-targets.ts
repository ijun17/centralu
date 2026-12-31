import { z } from 'zod'
import { RpcMethods, errorMessage, sameApp } from '@cc/protocol'
import type { WindowRpc } from './sessions/window-rpc.js'
import { plainQuoted } from './kernel/tool-answers.js'
import { asObj, str } from './kernel/json-value.js'

export function asItRuns(method: string, params: unknown): { ok: true; params: unknown } | { ok: false; why: string } {
  const schema = methodParams(method)
  if (!schema) return { ok: false, why: `${method} is not a method this host knows` }
  const parsed = schema.safeParse(params ?? {})
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.length ? ` (${issue.path.join('.')})` : ''
    return { ok: false, why: `its parameters do not fit ${method}${where}: ${issue?.message ?? 'not valid'}` }
  }
  return { ok: true, params: parsed.data }
}

function methodParams(method: string): z.ZodType | null {
  const methods: Record<string, { params: z.ZodType } | undefined> = RpcMethods
  return Object.hasOwn(methods, method) ? (methods[method]?.params ?? null) : null
}

const EFFECTS: Record<string, (p: Record<string, unknown>) => string> = {
  'agents.deleteSession': (p) =>
    'The session moves to the session archive' +
    (p.worktree === 'delete' ? ', and its worktree is deleted with everything in it' : p.worktree === 'keep' || p.deleteWorktree === false ? '; its worktree stays' : ', and its worktree is deleted if nothing in it is unsaved') +
    (p.deleteExternal === true ? ", and the tool's own conversation file is deleted when the session is deleted from the archive for good, unless another session still needs it" : '') +
    '.',
  'trash.deleteWorktree': () => 'The worktree the archived session worked in is deleted with everything in it, unsaved work included.',
  'agents.archiveIfAtRest': () => 'The session moves to the session archive if that loses nothing it holds.',
  'agents.deleteAssistantSkill': (p) => `The Assistant skill ${plainQuoted(str(p.name), 120)} is deleted.`,
  'projects.delete': (p) =>
    'The project leaves Centralu with its usage. Its sessions go to the session archive, and their worktrees are deleted if nothing in them is unsaved. ' +
    (p.deleteFiles === true ? 'Centralu asks the computer it is on to move its folder to its Trash; the folder stays if that computer cannot.' : 'Its folder stays.'),
  'miniapps.remove': (p) =>
    typeof p.machine === 'string'
      ? "If that machine runs an older Centralu, the mini app's folder moves out of its project into that machine's data folder, which keeps it, and the mini app is taken off every session it was attached to. Otherwise nothing changes: a mini app goes with its project."
      : 'Nothing changes: a mini app goes with its project.',
  'machines.remove': () => "The machine is unlinked: its sessions and projects leave this computer's lists.",
  'machines.uninstall': () => 'The host there stops, and what this computer installed there is removed.',
}

export function effectOf(method: string, params: unknown): string {
  const effect = Object.hasOwn(EFFECTS, method) ? EFFECTS[method] : undefined
  return effect ? `${effect(asObj(params))} ` : ''
}

const Named = z.object({ id: z.string(), name: z.string(), machine: z.string().nullable().optional() })
const ProjectRow = Named.extend({ path: z.string() })
const AppRow = z.object({ appId: z.string(), projectId: z.string().nullable(), name: z.string().nullable(), machine: z.string().nullable().optional() })

export async function namedTargets(rpc: WindowRpc, params: unknown): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  const p = asObj(params)
  const parts: string[] = []
  const list = async <T>(method: string, schema: z.ZodType<T>, args: unknown = {}): Promise<T[]> => {
    const rows = z.array(z.unknown()).safeParse(await rpc(method, args))
    return rows.success ? rows.data.flatMap((r) => { const one = schema.safeParse(r); return one.success ? [one.data] : [] }) : []
  }
  const on = (machine: string | null | undefined): string => (machine ? ` on the linked machine ${quoted(machine)}` : '')
  let machineNamed = false
  try {
    if (typeof p.sessionId === 'string') {
      const s = (await list('sessions.list', Named)).find((r) => r.id === p.sessionId)
      if (!s) return { ok: false, why: 'it names a session this computer does not have' }
      parts.push(`the session ${quoted(s.name)}${on(s.machine)}`)
      machineNamed ||= !!s.machine
    }
    if (typeof p.projectId === 'string' && typeof p.appId !== 'string') {
      const r = (await list('projects.list', ProjectRow)).find((x) => x.id === p.projectId)
      if (!r) return { ok: false, why: 'it names a project this computer does not have' }
      parts.push(`the project ${quoted(r.name)} (${plainQuoted(r.path, 300)})${on(r.machine)}`)
      machineNamed ||= !!r.machine
    }
    if (typeof p.appId === 'string') {
      const appId = p.appId
      const machine = typeof p.machine === 'string' ? p.machine : undefined
      const projectId = typeof p.projectId === 'string' ? p.projectId : null
      const a = (await list('miniapps.list', AppRow, machine ? { machine } : {})).find((x) => sameApp(x, { appId, projectId, machine }))
      if (!a) return { ok: false, why: 'it names a mini app this computer does not have' }
      parts.push(`the mini app ${quoted(a.name ?? a.appId)} [${a.appId}]${on(a.machine)}`)
      machineNamed ||= !!a.machine
    }
    const machineId = typeof p.machineId === 'string' ? p.machineId : !machineNamed && typeof p.machine === 'string' ? p.machine : null
    if (machineId !== null) {
      const m = (await list('machines.list', Named)).find((x) => x.id === machineId)
      if (!m) return { ok: false, why: 'it names a linked machine this computer does not have' }
      parts.push(`the linked machine ${quoted(m.name)}`)
    }
  } catch (e) {
    return { ok: false, why: `what it names could not be read (${errorMessage(e)})` }
  }
  return { ok: true, text: parts.join(', ') }
}

const quoted = (name: string): string => plainQuoted(name, 120)
