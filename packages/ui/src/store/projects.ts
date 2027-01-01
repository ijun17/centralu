import { forgetArrivalsOf } from './apps.js'
import { errorMessage, type ProjectInfo } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { forgetSessions } from './sessionList.js'
import { coalescedRead } from './single-flight.js'
import { machinesHoldingMirror } from './machines.js'
import { inOrder, omitKey, stillInOrder } from './patch.js'
import { machineNameOf, worksInProjectFolder } from './names.js'
import { sessionOnScreen } from './screens.js'

const PROJECT_SETTING_KEYS = ['path', 'name', 'trusted', 'commands', 'worktreeSetup', 'worktreeManager', 'defaultTool', 'defaultModels'] as const satisfies readonly (keyof ProjectInfo)[]

const projectWrites = { clock: 0, flying: new Map<string, number>(), last: new Map<string, number>(), held: new Set<string>() }

export async function writingProject<T>(projectId: string, refresh: () => void, run: () => Promise<T>): Promise<T> {
  const w = projectWrites
  w.flying.set(projectId, (w.flying.get(projectId) ?? 0) + 1)
  w.last.set(projectId, ++w.clock)
  try {
    return await run()
  } finally {
    const left = (w.flying.get(projectId) ?? 1) - 1
    if (left) w.flying.set(projectId, left)
    else w.flying.delete(projectId)
    w.last.set(projectId, ++w.clock)
    if (!left && w.held.delete(projectId)) refresh()
  }
}

function applyProjects({ list, began }: { list: ProjectInfo[]; began: number }, set: StoreSet, get: StoreGet): boolean {
  let again = false
  const before = get().projects
  set((s) => {
    const next = { ...s.projects }
    let changed = false
    for (const p of list) {
      const cur = s.projects[p.id]
      if (!cur) {
        next[p.id] = p
        changed = true
        continue
      }
      const known = !p.gitUnread && (cur.gitUnread || cur.git?.unknown || cur.folderMissing !== p.folderMissing) ? withGitOf(cur, p) : cur
      if (known !== cur) {
        next[p.id] = known
        changed = true
      }
      if (PROJECT_SETTING_KEYS.some((k) => JSON.stringify(cur[k]) !== JSON.stringify(p[k]))) {
        if (projectWrites.flying.has(p.id)) projectWrites.held.add(p.id)
        else if ((projectWrites.last.get(p.id) ?? 0) > began) again = true
        else {
          next[p.id] = p.path !== cur.path || p.trusted !== cur.trusted ? p : { ...known, ...Object.fromEntries(PROJECT_SETTING_KEYS.map((k) => [k, p[k]])) }
          changed = true
        }
      }
    }
    return changed ? { projects: next } : {}
  })
  for (const { id, path, trusted } of Object.values(get().projects)) {
    const was = before[id]
    if (!was || (was.path === path && was.trusted === trusted)) continue
    get().refreshProjectGit(id)
    if (was.folderMissing && was.path !== path) for (const x of Object.values(get().sessions)) if (x.projectId === id && worksInProjectFolder(x, was) && sessionOnScreen(get(), x.id)) void get().wake(x.id)
  }
  return again
}

function joinProject(s: Pick<AppState, 'projects' | 'trustAsk'>, p: ProjectInfo): Pick<AppState, 'projects' | 'trustAsk'> {
  return { projects: { ...s.projects, [p.id]: p }, trustAsk: p.trusted ? s.trustAsk : p.id }
}

const GIT_REFRESH_MS = 800

const gitRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>()

const gitReads = { begun: 0, newestAnswered: new Map<string, number>() }

export async function readProjectGit(projectId: string, set: StoreSet, get: StoreGet): Promise<void> {
  const mine = ++gitReads.begun
  const asked = get().projects[projectId]
  const read = await get().platform?.projects.gitStatus({ projectId }).catch(() => null)
  if ((gitReads.newestAnswered.get(projectId) ?? 0) > mine) return
  if (read && !read.git?.unknown) gitReads.newestAnswered.set(projectId, mine)
  set((s) => {
    const cur = s.projects[projectId]
    if (!cur || !asked || (!read && !cur.gitUnread)) return {}
    const next = withGitOf(cur, read ?? { ...asked, git: { isRepo: true, branch: '', changedFiles: 0, unknown: true } })
    if (!cur.gitUnread && next.folderMissing === cur.folderMissing && (sameGit(cur.git, next.git) || (next.git?.unknown && cur.git))) return {}
    return { projects: { ...s.projects, [projectId]: next } }
  })
}

function withGitOf(row: ProjectInfo, said: ProjectInfo): ProjectInfo {
  if (said.trusted !== row.trusted || said.path !== row.path) return row
  const { gitUnread: _read, ...rest } = row
  return { ...rest, git: said.git, folderMissing: said.folderMissing }
}

function sameGit(a: ProjectInfo['git'], b: ProjectInfo['git']): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.branch === b.branch &&
    a.changedFiles === b.changedFiles &&
    a.isRepo === b.isRepo &&
    a.denied === b.denied &&
    a.more === b.more &&
    a.unknown === b.unknown
  )
}

type ProjectActions = Pick<
  AppState,
  | 'setWorktreeTrunk'
  | 'addProject'
  | 'setProjectFolder'
  | 'createProject'
  | 'refreshProjects'
  | 'answerTrustAsk'
  | 'askTrust'
  | 'setProjectTrusted'
  | 'deleteProject'
  | 'refreshProjectGit'
  | 'gitStage'
  | 'gitCommit'
  | 'gitCheckout'
  | 'saveWorktreeSetup'
  | 'setProjectCommands'
  | 'loadCommandRuns'
  | 'runCommand'
  | 'stopCommand'
  | 'watchProjectDirs'
  | 'reorderProjects'
>

const watchFailureSaid = new Set<string>()

export const projectActions = (set: StoreSet, get: StoreGet): ProjectActions => ({
  async setWorktreeTrunk(projectId, baseBranch) {
    const platform = get().platform
    if (!platform) return
    await writingProject(projectId, () => void get().refreshProjects(), async () => {
      try {
        await platform.worktrees.setTrunk({ projectId, baseBranch })
      } catch (e) {
        throw new Error(`Could not set the trunk: ${errorMessage(e)}`)
      }
      set((s) => {
        const p = s.projects[projectId]
        return p
          ? { projects: { ...s.projects, [projectId]: { ...p, worktreeManager: { sessionId: p.worktreeManager?.sessionId ?? '', baseBranch } } } }
          : {}
      })
    })
  },

  async addProject(path, machine) {
    const p = await get().platform!.projects.add({ path, machine })
    set((s) => joinProject(s, p))
    return p
  },

  async setProjectFolder(projectId, path) {
    await get().platform?.projects.setFolder({ projectId, path })
    await get().refreshProjects()
  },

  async createProject(name, parent, machine, source) {
    const p = await get().platform!.projects.create({ name, parent, machine, source })
    set((s) => joinProject(s, p))
    return p
  },

  refreshProjects() {
    return coalescedRead(
      'projects',
      get,
      async (platform) => {
        const began = projectWrites.clock
        return { list: await platform.projects.list(), began }
      },
      (read) => applyProjects(read, set, get),
    )
  },

  askTrust(projectId) {
    if (get().projects[projectId]) set({ trustAsk: projectId })
  },

  async answerTrustAsk(trust) {
    const id = get().trustAsk
    if (!id) return
    set({ trustAsk: null })
    if (trust) await get().setProjectTrusted(id, true)
  },

  async setProjectTrusted(projectId, trusted) {
    const platform = get().platform
    if (!platform || !get().projects[projectId]) return
    await writingProject(projectId, () => void get().refreshProjects(), async () => {
      try {
        await platform.projects.setTrusted({ projectId, trusted })
        set((s) => {
          const p = s.projects[projectId]
          return p ? { projects: { ...s.projects, [projectId]: { ...p, trusted, git: null, gitUnread: true } } } : {}
        })
        void readProjectGit(projectId, set, get)
        forgetArrivalsOf(get, set, projectId)
        const running = Object.values(get().sessions).some((x) => x.projectId === projectId && x.live)
        if (running) set({ toast: 'Running sessions here pick up the new trust when they restart or resume.' })
      } catch (e) {
        set({ toast: `Could not change trust: ${errorMessage(e)}` })
      }
    })
  },

  async deleteProject(projectId, deleteFiles) {
    const platform = get().platform
    const project = get().projects[projectId]
    if (!platform || !project) return
    const { machine, path } = project
    const removed = await platform.projects.delete({ projectId, ...(deleteFiles ? { deleteFiles: true } : {}) })
    if (removed.folder === 'stayed') {
      set({ toast: `The project is deleted, but its folder ${path} stayed${machine ? ` on ${machineNameOf(get().machines, machine)}` : ''}: ${removed.reason ?? 'it could not be moved'}.` })
    }
    set((s) => {
      const projects = omitKey(s.projects, projectId)
      const doomed = Object.values(s.sessions)
        .filter((x) => x.projectId === projectId)
        .map((x) => x.id)
      const sessions = { ...s.sessions }
      for (const id of doomed) delete sessions[id]
      return {
        projects,
        sessions,
        ...forgetSessions(s, new Set(doomed)),
        gitEpoch: omitKey(s.gitEpoch, projectId),
        expandedDirs: omitKey(s.expandedDirs, projectId),
        commandRuns: omitKey(s.commandRuns, projectId),
        focusedProjectId: s.focusedProjectId === projectId ? null : s.focusedProjectId,
        trustAsk: s.trustAsk === projectId ? null : s.trustAsk,
        foldedProjects: s.foldedProjects.filter((id) => id !== projectId),
        projectPanels: Object.fromEntries(Object.entries(s.projectPanels).filter(([id]) => id !== projectId)),
      }
    })
    get().saveWorkspace()
    get().pruneFoldedGroups()
  },

  refreshProjectGit(projectId) {
    const pending = gitRefreshTimers.get(projectId)
    if (pending !== undefined) clearTimeout(pending)
    gitRefreshTimers.set(
      projectId,
      setTimeout(() => {
        gitRefreshTimers.delete(projectId)
        if (!get().platform || !get().projects[projectId]) return
        set((s) => ({ gitEpoch: { ...s.gitEpoch, [projectId]: (s.gitEpoch[projectId] ?? 0) + 1 } }))
        void readProjectGit(projectId, set, get)
      }, GIT_REFRESH_MS),
    )
  },

  async gitStage(projectId, paths, unstage) {
    await get().platform!.git.stage({ projectId, paths, unstage })
    get().refreshProjectGit(projectId)
  },

  async gitCommit(projectId, message) {
    const res = await get().platform!.git.commit({ projectId, message })
    get().refreshProjectGit(projectId)
    return res
  },

  async gitCheckout(projectId, branch) {
    const res = await get().platform!.git.checkout({ projectId, branch })
    get().refreshProjectGit(projectId)
    return res
  },

  async saveWorktreeSetup(projectId, setup) {
    const platform = get().platform
    const before = get().projects[projectId]
    if (!platform || !before) return
    await writingProject(projectId, () => void get().refreshProjects(), async () => {
      await platform.projects.setWorktreeSetup({ projectId, setup })
      const clean = setup && (setup.command || setup.copyFiles.length) ? setup : null
      set((s) => {
        const now = s.projects[projectId]
        return now ? { projects: { ...s.projects, [projectId]: { ...now, worktreeSetup: clean } } } : {}
      })
    })
  },

  async setProjectCommands(projectId, commands) {
    const platform = get().platform
    const before = get().projects[projectId]
    if (!platform || !before) return
    await writingProject(projectId, () => void get().refreshProjects(), async () => {
      set((s) => ({ projects: { ...s.projects, [projectId]: { ...(s.projects[projectId] ?? before), commands } } }))
      try {
        const saved = await platform.projects.setCommands({ projectId, commands })
        set((s) => {
          const now = s.projects[projectId]
          return now ? { projects: { ...s.projects, [projectId]: { ...now, commands: saved } } } : {}
        })
      } catch (e) {
        set((s) => {
          const now = s.projects[projectId]
          return {
            ...(now ? { projects: { ...s.projects, [projectId]: { ...now, commands: before.commands } } } : {}),
            toast: `Could not save commands: ${errorMessage(e)}`,
          }
        })
        const held = (await platform.projects.list().catch(() => null))?.find((x) => x.id === projectId)?.commands
        if (held) set((s) => {
          const now = s.projects[projectId]
          return now ? { projects: { ...s.projects, [projectId]: { ...now, commands: held } } } : {}
        })
      }
    })
  },

  async loadCommandRuns(projectId) {
    const platform = get().platform
    if (!platform) return
    try {
      const runs = (await platform.commands.state({ projectId })).runs
      set((s) => {
        const before = s.commandRuns[projectId] ?? {}
        return {
          commandRuns: {
            ...s.commandRuns,
            [projectId]: Object.fromEntries(
              runs.map((r) => {
                const was = before[r.command]
                return [r.command, was?.runId === r.runId ? { ...was, ...r } : r]
              }),
            ),
          },
        }
      })
    } catch {}
  },

  async runCommand(projectId, command) {
    const platform = get().platform
    if (!platform) return
    try {
      const info = await platform.commands.run({ projectId, command, cols: 100, rows: 30 })
      set((s) => ({
        commandRuns: {
          ...s.commandRuns,
          [projectId]: { ...s.commandRuns[projectId], [command]: info },
        },
      }))
    } catch (e) {
      set({ toast: `Could not run: ${errorMessage(e)}` })
    }
  },

  async stopCommand(projectId, command) {
    const platform = get().platform
    if (!platform) return
    const mark = (stopped: boolean) =>
      set((s) => {
        const r = s.commandRuns[projectId]?.[command]
        if (!r?.running) return {}
        return {
          commandRuns: {
            ...s.commandRuns,
            [projectId]: { ...s.commandRuns[projectId], [command]: { ...r, stopped } },
          },
        }
      })
    mark(true)
    try {
      await platform.commands.stop({ projectId, command })
    } catch (e) {
      mark(false)
      set({ toast: `Could not stop: ${errorMessage(e)}` })
    }
  },

  async watchProjectDirs(projectId, dirs) {
    const platform = get().platform
    if (!platform) return
    try {
      await platform.fs.watch({ projectId, paths: dirs })
      watchFailureSaid.delete(projectId)
    } catch (e) {
      if (watchFailureSaid.has(projectId)) return
      watchFailureSaid.add(projectId)
      set({ toast: `The file tree will not follow changes made outside it: ${errorMessage(e)}` })
    }
  },

  async reorderProjects(orderedIds) {
    const platform = get().platform
    if (!platform) return
    const before = get().projects
    set({ projects: Object.fromEntries(orderedIds.map((id) => [id, before[id]!]).filter(([, v]) => v)) })
    try {
      const fresh = await platform.projects.reorder({ orderedIds })
      set({ projects: Object.fromEntries(fresh.map((p) => [p.id, p])) })
      for (const id of machinesHoldingMirror(get())) void get().recoverMachine(id)
    } catch (e) {
      set((s) => ({
        ...(stillInOrder(s.projects, orderedIds) ? { projects: inOrder(s.projects, Object.keys(before)) } : {}),
        toast: `Could not save order: ${errorMessage(e)}`,
      }))
    }
  },
})
