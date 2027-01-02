import type { NormalizedEvent } from '@cc/protocol/client'
import type { StoreGet, StoreSet } from '../state.js'

type Read = (get: StoreGet, set: StoreSet, e?: NormalizedEvent) => unknown

const proposals = (get: StoreGet) => Promise.all([get().refreshMcpProposals(), get().refreshSkillProposals()])

const READS: Partial<Record<NormalizedEvent['type'], Read>> = {
  themes_changed: (get) => get().refreshThemes(),
  reports_changed: (get) => (get().reportsAsked ? get().refreshReports() : undefined),
  schedules_changed: (get) => get().refreshSchedules(),
  programs_changed: (_get, set) => set((s) => ({ programsHeard: s.programsHeard + 1 })),
  agents_changed: async (get, set) => {
    const tools = await get().platform?.agents.known().catch(() => null)
    if (tools) set({ tools })
  },
  prefs_changed: (get) => get().refreshPrefs(),
  grid_changed: (get) => get().refreshGrid(),
  miniapps_changed: (get) => get().refreshExternalApps(),
  assistant_proposals_changed: proposals,
  projects_changed: async (get, set, e) => {
    await get().refreshProjects()
    const added = e?.type === 'projects_changed' ? e.added : undefined
    const p = added ? get().projects[added] : undefined
    if (p && !p.trusted) set({ trustAsk: p.id })
  },
}

export function rereadFor(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  const read = READS[e.type]
  if (!read) return false
  void read(get, set, e)
  return true
}

export function rereadAll(get: StoreGet, set: StoreSet): Promise<void> {
  for (const read of new Set(Object.values(READS))) void read(get, set)
  void get().refreshHostRequests()
  return get().refreshMachines()
}
