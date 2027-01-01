import type { ProjectInfo, ToolName } from '@cc/protocol/client'

export class ProjectStore {
  list: ProjectInfo[] = []

  constructor(
    private readonly changedFiles: () => number,
    public lastPicked: ToolName | null,
  ) {}

  withGit(p: ProjectInfo): ProjectInfo {
    const defaultTool = p.defaultTool ?? this.lastPicked
    if (!p.trusted) return { ...p, defaultTool, git: null }
    return p.git ? { ...p, defaultTool, git: { ...p.git, changedFiles: this.changedFiles() } } : { ...p, defaultTool }
  }
}
