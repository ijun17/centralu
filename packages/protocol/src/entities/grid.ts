import { z } from 'zod'
import { MachineId } from '../machines.js'
import { AppId, ProjectId, SessionId } from './ids.js'

export const GRID_SPAN_MAX = 4

export const GridSpan = z.object({
  cols: z.number().int().min(1).max(GRID_SPAN_MAX),
  rows: z.number().int().min(1).max(GRID_SPAN_MAX),
})
export type GridSpan = z.infer<typeof GridSpan>

export const GridPanel = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: SessionId }),
  z.object({
    kind: z.literal('app'),
    projectId: ProjectId.nullable(),
    appId: AppId.min(1).max(128),
    span: GridSpan.optional(),
    machine: MachineId.optional(),
  }),
])
export type GridPanel = z.infer<typeof GridPanel>

export function gridWithSuccessor(panels: readonly GridPanel[], from: string, to: string): GridPanel[] | null {
  if (!panels.some((p) => p.kind === 'session' && p.sessionId === from)) return null
  return panels.map((p): GridPanel => (p.kind === 'session' && p.sessionId === from ? { kind: 'session', sessionId: to } : p))
}
