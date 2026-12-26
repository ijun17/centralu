import { agentLook, needsAnswer, saidState, type SessionInfo, type StoredMessage } from '@cc/protocol'

export type ResourceData = Record<string, unknown>

export type ResourceSource = {
  sessions(): SessionInfo[]
  projects(): { id: string; name: string }[]
  messages(sessionId: string): StoredMessage[]
  projectOf(sessionId: string): string | null
  asksPerson(): ReadonlySet<string>
  git(projectId: string): Promise<ResourceData>
}

export type OnFor = (projectId: string | null) => boolean

export class ResourceReader {
  constructor(private readonly source: ResourceSource) {}

  projects(on: OnFor): { id: string; name: string }[] {
    return this.source.projects().filter((p) => on(p.id)).map(({ id, name }) => ({ id, name }))
  }

  projectOf(sessionId: string): string | null {
    return this.source.projectOf(sessionId)
  }

  asksPerson(): ReadonlySet<string> {
    return this.source.asksPerson()
  }

  sharedFacts(on: OnFor, asksPerson = this.asksPerson()): string {
    const asking = [...asksPerson].filter((id) => on(this.source.projectOf(id))).sort()
    return JSON.stringify([this.projects(on), asking])
  }

  sessions(on: OnFor): ResourceData {
    const names = new Map(this.source.projects().map((p) => [p.id, p.name]))
    const asking = this.source.asksPerson()
    return {
      sessions: this.source
        .sessions()
        .filter((s) => on(s.projectId))
        .map((s) => ({
          id: s.id,
          name: s.name,
          project: s.projectId ? (names.get(s.projectId) ?? null) : null,
          kind: s.kind,
          tool: s.tool,
          state: saidState(s),
          live: s.live,
          createdAt: s.createdAt,
          waitingSince: s.waitingSince,
          branch: s.worktree?.branch ?? null,
          appId: s.appId,
          askedBy: s.askedBy && on(this.source.projectOf(s.askedBy)) ? s.askedBy : null,
          level: s.level ?? null,
          machine: s.machine ?? null,
          look: agentLook(s),
          needsAnswer: needsAnswer(s),
          pr: s.worktreePr,
          merged: s.worktreeMerged,
          asksPerson: asking.has(s.id),
        })),
    }
  }

  transcript(sessionId: string, on: OnFor): ResourceData | null {
    const s = this.source.sessions().find((x) => x.id === sessionId)
    return s && on(s.projectId) ? { messages: this.source.messages(s.id) } : null
  }

  async git(projectId: string, on: OnFor): Promise<ResourceData | null> {
    return on(projectId) && this.source.projects().some((p) => p.id === projectId) ? this.source.git(projectId) : null
  }
}
