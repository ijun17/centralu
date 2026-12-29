import { declare, ack, type Declaration } from './declare.js'
import type { RpcServices } from './whole-host.js'
import type { UiCrash } from '../ui-crash-log.js'
import type { UiPreferenceStore } from '../preferences/port.js'
import type { SessionLayout } from '../sessions/port.js'
import type { CallContext } from '../transport/server.js'
import { HUB } from '../links/routes.js'
import { rpcError } from '../kernel/rpc-error.js'

type WindowContext = Pick<RpcServices, 'requests' | 'memoryProbe' | 'programs'> & {
  reportUiCrash: (c: UiCrash) => void
  readonly prefs: Pick<UiPreferenceStore, 'saveWorkspace' | 'loadWorkspace'>
  readonly layout: Pick<SessionLayout, 'grid' | 'setGridView'>
}

const programsOf = ({ programs }: WindowContext, call: CallContext | undefined) => {
  if (!programs || !call?.window) throw rpcError('Programs are allowed and revoked only in a Centralu window of this computer')
  return programs
}

export const DECLARATIONS: readonly Declaration<WindowContext>[] = [
  declare('programs.list', {
    rights: 'window',
    route: HUB,
    handler: async (_p, host, call) => programsOf(host, call).list(),
  }),
  declare('programs.allow', {
    rights: 'window',
    route: HUB,
    handler: async ({ name }, host, call) => programsOf(host, call).allow(name),
  }),
  declare('programs.revoke', {
    rights: 'window',
    route: HUB,
    handler: async ({ programId }, host, call) => ack(programsOf(host, call).revoke(programId)),
  }),
  declare('requests.list', {
    rights: 'window',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { requests }) => requests?.list() ?? [],
  }),
  declare('requests.answer', {
    rights: 'window',
    route: HUB,
    handler: async (p, { requests }) => {
      const a = p
      return { ok: requests?.answer(a.requestId, a.decision) ?? false }
    },
  }),
  declare('ui.reportCrash', {
    rights: 'window',
    route: HUB,
    handler: async (p, { reportUiCrash }) => {
      reportUiCrash(p)
      return {}
    },
  }),
  declare('ui.reportMemory', {
    rights: 'window',
    route: HUB,
    handler: async (p, { memoryProbe }) => memoryProbe?.report(p) ?? { on: false },
  }),
  declare('workspace.save', {
    rights: 'window',
    route: HUB,
    handler: async (p, { prefs }) => ack(prefs.saveWorkspace(p.layout)),
  }),
  declare('workspace.load', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { prefs }) => prefs.loadWorkspace(),
  }),
  declare('grid.get', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { layout }) => layout.grid(),
  }),
  declare('grid.set', {
    rights: 'window',
    route: HUB,
    handler: async (p, { layout }) => layout.setGridView(p.panels),
  }),
]
