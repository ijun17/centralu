import { declare, ack, type Declaration } from './declare.js'
import type { RpcServices } from './whole-host.js'
import type { UiCrash } from '../ui-crash-log.js'
import type { UiPreferenceStore } from '../preferences/port.js'
import type { SessionLayout } from '../sessions/port.js'
import { HUB } from '../links/routes.js'

/** The RPC methods of window (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** What the handlers reach of the host: the host requests and the memory probe (`RpcServices`), the crash log, the workspace and the grid */
type WindowContext = Pick<RpcServices, 'requests' | 'memoryProbe'> & {
  reportUiCrash: (c: UiCrash) => void
  readonly prefs: Pick<UiPreferenceStore, 'saveWorkspace' | 'loadWorkspace'>
  readonly layout: Pick<SessionLayout, 'grid' | 'setGridView'>
}

export const DECLARATIONS: readonly Declaration<WindowContext>[] = [
  declare('requests.list', {
    /** Every waiting card with another program's parameters: the window's to read, as it alone answers them */
    rights: 'window',
    // The hub's own windows answer the hub's own host (#665); a linked machine's events never ask them
    // Host requests are this host's own (#1405): a linked machine's limited callers are refused there, not carded here
    route: HUB,
    raw: true,
    // The person's answers to the limited credential's calls (#1405). Without the service (tests) nothing ever waits
    handler: async (_p: unknown, { requests }) => requests?.list() ?? [],
  }),
  declare('requests.answer', {
    /** The person's answer to a host request: a card answering itself means nothing */
    rights: 'window',
    route: HUB,
    handler: async (p, { requests }) => {
      const a = p
      return { ok: requests?.answer(a.requestId, a.decision) ?? false }
    },
  }),
  declare('ui.reportCrash', {
    /** A window's crash report for the host log: a line written, nothing changed */
    rights: 'window',
    // The host the window talks to logs it: a crash in this window is that host's to know, not a linked machine's
    route: HUB,
    handler: async (p, { reportUiCrash }) => {
      reportUiCrash(p)
      return {}
    },
  }),
  declare('ui.reportMemory', {
    /** A window's counts for the memory probe (memory-probe.ts): a line written while it is on, nothing changed */
    rights: 'window',
    // The probe is the host's the window talks to, as its crash log is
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
