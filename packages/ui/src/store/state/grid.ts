import type {
  GridPanel,
  GridSpan,
} from '@cc/protocol/client'
import type {
  ProjectArrangement,
} from '@cc/core'

export type GridSlice = {
  projectPanels: Record<string, ProjectArrangement>
  arrangeProject(projectId: string, next: ProjectArrangement): void
  appSpans: Record<string, GridSpan>
  setAppSpan: (projectId: string | null, appId: string, span: GridSpan | null, machine?: string | null) => void
  setGridPanelSpan(key: string, span: GridSpan | null): Promise<void>
  gridPanels: GridPanel[]
  setGridPanels(panels: GridPanel[]): Promise<void>
}
