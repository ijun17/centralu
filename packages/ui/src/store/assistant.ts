import { initialSession, PROPOSAL_ID_PREFIX, stampProposals, type PendingProposal } from '@cc/core'
import { errorMessage, type ToolName } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { raiseRow } from './events/notices.js'
import { answerOnce, inFlightKey } from './sessions/answers.js'
import { replayPendingEvents } from './sessionList.js'

type AssistantActions = Pick<
  AppState,
  | 'openAssistant'
  | 'askAssistant'
  | 'completeIntro'
  | 'chooseAssistantTool'
  | 'refreshMcpProposals'
  | 'refreshSkillProposals'
  | 'resolveProposal'
>

export function assistantScreen(id?: string): Pick<AppState, 'view' | 'introSeen' | 'overlay'> & Partial<Pick<AppState, 'assistantId'>> {
  return { view: 'assistant', introSeen: true, overlay: null, ...(id ? { assistantId: id } : {}) }
}

type Proposed = readonly { name: string }[]

function raiseProposals(kind: PendingProposal['kind'], before: Proposed, now: Proposed, set: StoreSet, get: StoreGet): void {
  for (const { name } of now) {
    const id = `${PROPOSAL_ID_PREFIX}${kind}:${name}`
    if (!before.some((p) => p.name === name)) raiseRow(id, id, set, get)
  }
}

async function recordChoice(set: StoreSet, get: StoreGet, tool: ToolName): Promise<boolean> {
  try {
    await get().platform?.assistant.configure({ tool })
    set({ assistantTool: tool })
    return true
  } catch (e) {
    set({ toast: `Could not save the choice: ${errorMessage(e)}` })
    return false
  }
}

export const assistantActions = (set: StoreSet, get: StoreGet): AssistantActions => ({
  async openAssistant() {
    const platform = get().platform
    if (!platform) return
    set(assistantScreen())
    get().saveWorkspace()
    try {
      const info = await platform.assistant.peek()
      if (!info) return
      set((s) => ({
        assistantId: info.id,
        sessions: {
          ...s.sessions,
          [info.id]: s.sessions[info.id] ?? initialSession({ ...info, projectId: null }),
        },
      }))
      replayPendingEvents(get)
      if (!get().chat[info.id]) void get().loadHistory(info.id)
    } catch (e) {
      set({ view: 'focus', toast: `Could not open the Assistant: ${errorMessage(e)}` })
    }
  },

  async askAssistant(text) {
    const platform = get().platform
    if (!platform) return false
    let id = get().assistantId
    if (!id) {
      set({ assistantWaking: true })
      try {
        const info = await platform.assistant.get()
        set((s) => ({
          assistantId: info.id,
          sessions: {
            ...s.sessions,
            [info.id]: s.sessions[info.id] ?? initialSession({ ...info, projectId: null }),
          },
        }))
        replayPendingEvents(get)
        id = info.id
      } catch (e) {
        set({ toast: `Could not start the Assistant: ${errorMessage(e)}` })
        return false
      } finally {
        set({ assistantWaking: false })
      }
    }
    await get().send(id, text)
    return true
  },

  async completeIntro(tool) {
    set({ introSeen: true })
    get().saveWorkspace()
    await recordChoice(set, get, tool)
    void get().openAssistant()
  },

  async chooseAssistantTool(tool) {
    const platform = get().platform
    if (!platform) return false
    let id = get().assistantId
    if (!id) {
      try {
        id = (await platform.assistant.peek())?.id ?? null
      } catch (e) {
        set({ toast: `Could not switch the agent: ${errorMessage(e)}` })
        return false
      }
    }
    return id ? get().switchTool(id, tool) : recordChoice(set, get, tool)
  },

  async refreshMcpProposals(first = false) {
    const platform = get().platform
    if (!platform) return
    try {
      const r = await platform.agents.mcpProposals()
      const before = get().mcpProposals
      set({ mcpProposals: stampProposals(before, r.proposals, Date.now()) })
      if (!first) raiseProposals('mcp', before, r.proposals, set, get)
    } catch {}
  },

  async refreshSkillProposals(first = false) {
    const platform = get().platform
    if (!platform) return
    try {
      const r = await platform.agents.skillProposals()
      const before = get().skillProposals
      set({ skillProposals: stampProposals(before, r.proposals, Date.now()) })
      if (!first) raiseProposals('skill', before, r.proposals, set, get)
    } catch {}
  },

  async resolveProposal({ kind, name }, approve) {
    const platform = get().platform
    if (!platform) return
    const skill = kind === 'skill'
    await answerOnce(inFlightKey(kind, name), set, get, async () => {
      try {
        await (skill ? platform.agents.resolveSkillProposal({ name, approve }) : platform.agents.resolveMcpProposal({ name, approve }))
        const done = skill ? `Skill saved: ${name} — restarting the Assistant so it takes effect` : `Installed ${name}`
        set({ toast: approve ? done : `Dismissed ${skill ? 'skill' : 'MCP'} proposal: ${name}` })
      } catch (e) {
        set({ toast: `Could not resolve the proposal: ${errorMessage(e)}` })
      }
      await (skill ? get().refreshSkillProposals() : get().refreshMcpProposals())
    })
  },
})
