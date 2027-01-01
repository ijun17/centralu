import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { buildInbox, isAway, isInTurn, type InboxItem, type WaitingCounts } from '@cc/core'
import { openProjectOf, useStore, type AppState } from './store.js'
import { busyNow, type ToolDescriptor, type KnownTool, type ToolName } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { candidates, inboxCounts } from './inbox.js'
import { machineNameOf, projectMachineOf, sidebarProjectIdOf } from './names.js'

export function useTools(): KnownTool[] {
  return useStore((s) => s.tools)
}

export function sessionReachable(s: Pick<AppState, 'connection' | 'sessions' | 'machines'>, sessionId: string): boolean {
  const machine = s.sessions[sessionId]?.machine
  return s.connection === 'connected' && (!machine || s.machines[machine]?.status === 'connected')
}

export function toolMeta(tools: readonly ToolDescriptor[], tool: ToolName): ToolDescriptor {
  return tools.find((t) => t.name === tool) ?? { name: tool, label: tool, mark: '?', install: '', login: '' }
}

export function useRunsTool(tool: ToolName): boolean {
  return useStore((s) => s.tools.some((t) => t.name === tool))
}

export function useDeletesConversationFile(tool: ToolName): boolean {
  return useStore((s) => s.tools.find((t) => t.name === tool)?.deletesConversation === true)
}

export function useToolMeta(tool: ToolName): ToolDescriptor {
  const tools = useStore((s) => s.tools)
  return useMemo(() => toolMeta(tools, tool), [tools, tool])
}

export function currentStop(s: Pick<AppState, 'stopping' | 'workingSince'>, sessionId: string): AppState['stopping'][string] | undefined {
  const stop = s.stopping[sessionId]
  return stop?.turn === s.workingSince[sessionId] ? stop : undefined
}

export function useWorkingSince(sessionId: string): number | null {
  return useStore((s) => (isInTurn(s.sessions[sessionId]?.state) ? (s.workingSince[sessionId] ?? 0) : null))
}

export function useInbox(now: number): InboxItem[] {
  const sessions = useStore((s) => s.sessions)
  const mcpProposals = useStore((s) => s.mcpProposals)
  const skillProposals = useStore((s) => s.skillProposals)
  const appArrivals = useStore((s) => s.appArrivals)
  return useMemo(
    () => buildInbox(candidates({ sessions, mcpProposals, skillProposals, appArrivals }), now),
    [sessions, mcpProposals, skillProposals, appArrivals, now],
  )
}

export function useCounts(): WaitingCounts {
  return useStore(useShallow(inboxCounts))
}

export function busyHere(s: Pick<AppState, 'sessions' | 'resuming'>): number {
  return Object.values(s.sessions).filter((x) => !x.machine && !x.unreachable && busyNow({ ...x, live: x.live || !!s.resuming[x.id] })).length
}

export function useSessionsOf(projectId: string): SessionSummary[] {
  return useStore(useShallow((s) => Object.values(s.sessions).filter((x) => x.projectId === projectId)))
}

export function sidebarSessionsOf(s: Pick<AppState, 'sessions' | 'projects'>, projectId: string): SessionSummary[] {
  return Object.values(s.sessions).filter((x) => !!x.projectId && sidebarProjectIdOf(s.projects, x.projectId) === projectId)
}

export function useSidebarSessionsOf(projectId: string): SessionSummary[] {
  return useStore(useShallow((s) => sidebarSessionsOf(s, projectId)))
}

const NOT_IN_PANE = ['lastSeq', 'context', 'activity', 'thinking', 'plan', 'touchedPaths'] as const satisfies (keyof SessionSummary)[]

export type PaneSession = Omit<SessionSummary, (typeof NOT_IN_PANE)[number]>

function fieldsKept<T extends object>(from: T, to: T): boolean {
  for (const field in from) if (from[field] !== to[field] && !NOT_IN_PANE.some((left) => left === field)) return false
  return true
}

export function sessionSinceDrawn(sessionId: string): (s: Pick<AppState, 'sessions'>) => PaneSession | undefined {
  let drawn: PaneSession | undefined
  return (s) => {
    const now = s.sessions[sessionId]
    return (drawn = drawn && now && (drawn === now || (fieldsKept<PaneSession>(drawn, now) && fieldsKept<PaneSession>(now, drawn))) ? drawn : now)
  }
}

export function usePaneSession(sessionId: string): PaneSession | undefined {
  return useStore(sessionSinceDrawn(sessionId))
}

export function useFocusedSessionId(): string | undefined {
  return useStore((s) => (s.focusedSessionId ? s.sessions[s.focusedSessionId]?.id : undefined))
}

export function useSelectedSessionId(): string | null {
  return useStore((s) => (s.view === 'focus' ? s.focusedSessionId : null))
}

export function useIsProjectSelected(projectId: string): boolean {
  return useStore((s) => s.view === 'focus' && s.focusedProjectId === projectId && !s.focusedSessionId)
}

export function useIsProjectOpen(projectId: string): boolean {
  return useStore((s) => tintedProjectOf(s) === projectId)
}

export function tintedProjectOf(s: Parameters<typeof openProjectOf>[0]): string | null {
  const open = openProjectOf(s)
  return open && sidebarProjectIdOf(s.projects, open)
}

export function useProjectMachine(projectId: string | null | undefined): string | null {
  return useStore((s) => projectMachineOf(s.projects, projectId))
}

export function sessionFolderOf(state: Pick<AppState, 'sessions' | 'projects'>, sessionId: string): string | null {
  const s = state.sessions[sessionId]
  if (!s) return null
  return s.folder ?? s.worktree?.path ?? (s.projectId ? state.projects[s.projectId]?.path : undefined) ?? null
}

export function useSessionFolder(sessionId: string): string | null {
  return useStore((s) => sessionFolderOf(s, sessionId))
}

export function useMachineName(machine: string): string
export function useMachineName(machine: string | null | undefined): string | null
export function useMachineName(machine: string | null | undefined): string | null {
  return useStore((s) => (machine ? machineNameOf(s.machines, machine) : null))
}

export function isFolderMissing(s: Pick<AppState, 'projects' | 'machines'>, projectId: string | null | undefined): boolean {
  const p = projectId ? s.projects[projectId] : undefined
  return p?.folderMissing === true && !p.placeOf && !isAway(p, s.machines)
}

export function useSessionAway(sessionId: string): boolean {
  return useStore((s) => isAway(s.sessions[sessionId], s.machines))
}
