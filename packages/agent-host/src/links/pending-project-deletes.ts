import { errorMessage } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, PendingProjectDelete, PendingProjectDeleteList } from './link-deps.js'

export const TRIES = 5

type Host = {
  readonly machine: { readonly id: string; readonly name: string }
  readonly list: PendingProjectDeleteList
  readonly mirror: HeadersMirror
  heard(event: { type: 'session_deleted'; sessionId: string } | { type: 'projects_changed' }): void
  tell(text: string, key: string): void
  log(line: string): void
}

export class PendingProjectDeletes {
  private readonly failed = new Map<string, number>()

  constructor(private readonly host: Host) {}

  private owed(): PendingProjectDelete[] {
    return this.host.list.read().filter((d) => d.machine === this.host.machine.id)
  }

  private drop(keeps: (d: PendingProjectDelete) => boolean): void {
    const all = this.host.list.read()
    const left = all.filter((d) => d.machine !== this.host.machine.id || keeps(d))
    if (left.length !== all.length) this.host.list.write(left)
  }

  get any(): boolean {
    return this.owed().length > 0
  }

  get unasked(): boolean {
    return this.owed().some((d) => !this.failed.has(d.projectId))
  }

  keep(projectId: string): void {
    const { machine, mirror } = this.host
    const id = machine.id
    const projects = mirror.read(id, 'projects') ?? []
    const project = projects.find((p) => isObj(p) && p.id === projectId)
    const owed = this.owed().find((d) => d.projectId === projectId)
    const name = owed?.name ?? (isObj(project) && typeof project.name === 'string' ? project.name : projectId)
    if (!owed) this.host.list.write([...this.host.list.read(), { machine: id, projectId, name, at: Date.now() }])
    for (const s of mirror.read(id, 'sessions') ?? []) {
      if (isObj(s) && s.projectId === projectId && typeof s.id === 'string') this.host.heard({ type: 'session_deleted', sessionId: s.id })
    }
    if (project !== undefined) mirror.replace(id, 'projects', projects.filter((p) => p !== project))
    this.host.heard({ type: 'projects_changed' })
    this.host.log(`[links] ${machine.name}: project "${name}" was deleted here while it is away; it is deleted there when the link is back`)
  }

  async apply(call: (method: string, params: unknown) => Promise<unknown>, linkUp: () => boolean): Promise<void> {
    const { name } = this.host.machine
    const log = (line: string) => this.host.log(line)
    for (const d of this.owed()) {
      try {
        await call('projects.delete', { projectId: d.projectId })
        log(`[links] ${name}: deleted project "${d.name}", as asked here while it was away`)
        if (this.failed.has(d.projectId)) this.host.heard({ type: 'projects_changed' })
      } catch (err) {
        if (!linkUp()) {
          log(`[links] ${name}: the link went before it answered the delete of project "${d.name}"; it is asked again when the link is back`)
          return
        }
        const failed = (this.failed.get(d.projectId) ?? 0) + 1
        const why = errorMessage(err)
        if (failed < TRIES) {
          this.failed.set(d.projectId, failed)
          log(`[links] ${name}: could not delete project "${d.name}", as asked here while it was away: ${why}. It is asked again`)
          continue
        }
        log(`[links] ${name}: could not delete project "${d.name}", as asked here while it was away: ${why}. The project is listed again`)
        this.host.tell(
          `Couldn't delete "${d.name}" on ${name}, so it's back in the list. Delete it again to try once more.`,
          `project-delete:${d.machine}:${d.projectId}:${d.at}`,
        )
      }
      this.failed.delete(d.projectId)
      this.drop((x) => x.projectId !== d.projectId)
    }
  }

  forget(): void {
    this.failed.clear()
    this.drop(() => false)
  }
}
