import { untrustedRefusal, type ProjectInfo, type ToolName } from '@cc/protocol/client'
import { mockError } from './mock-error.js'

export class ProjectStore {
  list: ProjectInfo[] = []

  constructor(
    private readonly changedFiles: () => number,
    public lastPicked: ToolName | null,
  ) {}

  requireTrusted(projectId: string | null, boundary: string): void {
    const p = this.list.find((x) => x.id === projectId)
    if (p && !p.trusted) throw mockError(untrustedRefusal(p.name, boundary), 'refused')
  }

  withGit(p: ProjectInfo): ProjectInfo {
    const defaultTool = p.defaultTool ?? this.lastPicked
    if (!p.trusted) return { ...p, defaultTool, git: null }
    return p.git ? { ...p, defaultTool, git: { ...p.git, changedFiles: this.changedFiles() } } : { ...p, defaultTool }
  }
}
