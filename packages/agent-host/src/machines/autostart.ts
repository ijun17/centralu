import { autostartCommand, lastLine, NOT_FOUND, parseAutostart, type RemoteAutostart, type RemoteRun, type RemoteSpec } from '../links/tunnel.js'
import { tryParseJson } from '../kernel/json-value.js'

export type AutostartAction = 'on' | 'off' | 'remove' | 'status'

type AutostartUnasked = 'not_found' | 'too_old'

export function parseAutostartLine(stdout: string): { ok: boolean; state: RemoteAutostart; message: string | null } | null {
  for (const line of stdout.split(/\r?\n/).reverse()) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    const o = tryParseJson(t) as { v?: unknown; autostart?: { ok?: unknown; message?: unknown } } | null | undefined
    const state = o?.v === 1 ? parseAutostart(o.autostart) : null
    if (state && typeof o?.autostart?.ok === 'boolean') {
      return { ok: o.autostart.ok, state, message: typeof o.autostart.message === 'string' ? o.autostart.message : null }
    }
  }
  return null
}

const FAILED: Record<AutostartAction, string> = {
  on: 'could not be set to start at boot',
  off: 'could not stop starting at boot',
  remove: 'could not remove its start at boot',
  status: 'could not say whether it starts at boot',
}

export async function autostartRemote(
  c: { exec: (command: string) => Promise<RemoteRun>; spec: RemoteSpec; target: string },
  action: AutostartAction,
): Promise<RemoteAutostart> {
  const r = await c.exec(autostartCommand(c.spec, action))
  const unasked = (reason: AutostartUnasked, message: string) => Object.assign(new Error(message), { reason })
  if (r.stdout.includes(NOT_FOUND)) throw unasked('not_found', `Centralu is not installed on ${c.target}`)
  const answer = parseAutostartLine(r.stdout)
  if (!answer) {
    if (/unknown option for serve: --autostart/.test(r.stderr)) {
      throw unasked('too_old', `The Centralu on ${c.target} is too old to start at boot; update it first`)
    }
    const why = lastLine(r.stderr)
    throw new Error(`Centralu on ${c.target} gave no answer about starting at boot${why ? `: ${why}` : r.code ? ` (exit ${r.code})` : ''}`)
  }
  if (!answer.ok) throw new Error(`Centralu on ${c.target} ${FAILED[action]}: ${answer.message ?? 'no reason given'}`)
  return answer.state
}

export async function removeAutostart(c: Parameters<typeof autostartRemote>[0]): Promise<boolean> {
  try {
    await autostartRemote(c, 'remove')
    return true
  } catch (err) {
    if ((err as { reason?: AutostartUnasked }).reason) return false
    throw err
  }
}
