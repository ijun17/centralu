import type { ProjectInfo } from '@cc/protocol/client'

export class ProjectStore {
  list: ProjectInfo[] = []

  constructor(private readonly changedFiles: () => number) {}

  withGit(p: ProjectInfo): ProjectInfo {
    return p.git ? { ...p, git: { ...p.git, changedFiles: this.changedFiles() } } : { ...p }
  }
}
