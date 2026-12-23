import { errorMessage, folderNameError } from '@cc/protocol'
import type { ExternalApps, HostApps, MakeProject } from '../../apps/port.js'
import type { SettingsRecords } from '../../dev-services/store/settings.js'
import { readJsonObjects } from '../../kernel/json.js'

const clampLine = (text: string): string => (text.length > 500 ? `${text.slice(0, 499)}…` : text)

const MCP_PROPOSALS_KEY = 'assistant_mcp_proposals'
const LEGACY_MCP_SERVERS_KEY = 'orchestrator_mcp_servers'

const SKILL_PROPOSALS_KEY = 'assistant_skill_proposals'
const SKILLS_KEY = 'assistant_skills'
const SKILL_MAX_COUNT = 10
const SKILL_MAX_CHARS = 2_000

const isText = (v: unknown): v is string => typeof v === 'string'
const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText)

const storedList = readJsonObjects

export type McpProposal = { name: string; command: string; args: string[]; why?: string }
export type Skill = { name: string; content: string; why?: string }

export type ProposalRefused =
  | { why: 'serverName'; error: string }
  | { why: 'installed' | 'skillExists' | 'pending'; name: string }
  | { why: 'folderName'; name: string }
  | { why: 'skillName' | 'empty' }
  | { why: 'tooLong'; length: number; max: number }
  | { why: 'full'; max: number }

export type ProposalAnswer = { ok: true } | { ok: false; refused: ProposalRefused }
const isMcp = (x: Record<string, unknown>) => isText(x.name) && isText(x.command) && isTextList(x.args)
const isSkill = (x: Record<string, unknown>) => isText(x.name) && isText(x.content)

export interface ProposalResult {
  ok: boolean
  error?: string
}

export type ProposalOutcome = ProposalResult & { restart: boolean }

export class AssistantProposals {
  constructor(
    private readonly store: Pick<SettingsRecords, 'appSetting' | 'setAppSetting' | 'deleteAppSetting' | 'list'>,
    private readonly apps: () => ExternalApps | undefined,
    private readonly proposedMcpServerNameError: HostApps['proposedMcpServerNameError'],
    private readonly makeProject: MakeProject,
    private readonly changed: () => void = () => {},
  ) {}

  private list<T extends object>(key: string, has: (x: Record<string, unknown>) => boolean) {
    return this.store.list<T>(key, has)
  }

  mcpProposals(): { name: string; command: string; args: string[]; why?: string }[] {
    return this.list<McpProposal>(MCP_PROPOSALS_KEY, isMcp).read()
  }

  proposeMcpServer(spec: McpProposal): ProposalAnswer {
    const nameError = this.proposedMcpServerNameError(spec.name)
    if (nameError) return { ok: false, refused: { why: 'serverName', error: nameError } }
    if (folderNameError(spec.name, true)) return { ok: false, refused: { why: 'folderName', name: spec.name } }
    if (this.userAppExists(spec.name)) return { ok: false, refused: { why: 'installed', name: spec.name } }
    if (this.mcpProposals().some((p) => p.name === spec.name)) return { ok: false, refused: { why: 'pending', name: spec.name } }
    const proposals = this.mcpProposals()
    proposals.push({ name: spec.name, command: spec.command, args: spec.args, why: spec.why })
    this.list<McpProposal>(MCP_PROPOSALS_KEY, isMcp).write(proposals)
    this.changed()
    return { ok: true }
  }

  proposeSkill(spec: Skill): ProposalAnswer {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(spec.name)) return { ok: false, refused: { why: 'skillName' } }
    if (!spec.content.trim()) return { ok: false, refused: { why: 'empty' } }
    if (spec.content.length > SKILL_MAX_CHARS) return { ok: false, refused: { why: 'tooLong', length: spec.content.length, max: SKILL_MAX_CHARS } }
    if (this.assistantSkills().some((s) => s.name === spec.name)) return { ok: false, refused: { why: 'skillExists', name: spec.name } }
    if (this.assistantSkills().length >= SKILL_MAX_COUNT) return { ok: false, refused: { why: 'full', max: SKILL_MAX_COUNT } }
    if (this.skillProposals().some((p) => p.name === spec.name)) return { ok: false, refused: { why: 'pending', name: spec.name } }
    const proposals = this.skillProposals()
    proposals.push({ name: spec.name, content: spec.content, why: spec.why })
    this.list<Skill>(SKILL_PROPOSALS_KEY, isSkill).write(proposals)
    this.changed()
    return { ok: true }
  }

  private userAppExists(id: string): boolean {
    return !!this.apps()?.list().some((a) => a.appId === id && (a.projectId === null || a.root === true))
  }

  private legacyMcpServers(): { name: string; command: string; args: string[] }[] {
    return storedList(this.store.appSetting(LEGACY_MCP_SERVERS_KEY), isMcp)
  }

  async migrateApprovedMcpServers(rt: ExternalApps): Promise<void> {
    const legacy = this.legacyMcpServers()
    if (legacy.length === 0) {
      if (this.store.appSetting(LEGACY_MCP_SERVERS_KEY) !== null) this.store.deleteAppSetting(LEGACY_MCP_SERVERS_KEY)
      return
    }
    const left: typeof legacy = []
    for (const s of legacy) {
      try {
        await rt.installRootApp(
          {
            id: s.name,
            name: s.name,
            description: clampLine(`Previously approved MCP server (propose_mcp_server): ${[s.command, ...s.args].join(' ')}`),
            server: { command: s.command, args: s.args },
          },
          this.makeProject,
        )
      } catch (err) {
        left.push(s)
        console.error(`[add-ons] approved MCP server "${s.name}" was not moved into an add-on: ${errorMessage(err)}`)
      }
    }
    if (left.length === 0) this.store.deleteAppSetting(LEGACY_MCP_SERVERS_KEY)
    else this.store.setAppSetting(LEGACY_MCP_SERVERS_KEY, JSON.stringify(left))
    const moved = legacy.length - left.length
    if (moved > 0) console.error(`[add-ons] ${moved} approved MCP server(s) moved into root add-ons`)
  }

  skillProposals(): { name: string; content: string; why?: string }[] {
    return this.list<Skill>(SKILL_PROPOSALS_KEY, isSkill).read()
  }

  assistantSkills(): { name: string; content: string }[] {
    return this.list<Skill>(SKILLS_KEY, isSkill).read()
  }

  resolveSkillProposal(name: string, approve: boolean): ProposalOutcome {
    const proposals = this.skillProposals()
    const hit = proposals.find((p) => p.name === name)
    if (!hit) return { ok: false, error: `No pending skill proposal named "${name}"`, restart: false }
    this.list<Skill>(SKILL_PROPOSALS_KEY, isSkill).write(proposals.filter((p) => p.name !== name))
    if (!approve) {
      this.changed()
      return { ok: true, restart: false }
    }

    const skills = this.assistantSkills().filter((s) => s.name !== name)
    skills.push({ name: hit.name, content: hit.content })
    this.list<Skill>(SKILLS_KEY, isSkill).write(skills)
    this.changed()
    return { ok: true, restart: true }
  }

  deleteAssistantSkill(name: string): ProposalOutcome {
    const skills = this.assistantSkills()
    if (!skills.some((s) => s.name === name)) return { ok: false, error: `No skill named "${name}"`, restart: false }
    this.list<Skill>(SKILLS_KEY, isSkill).write(skills.filter((s) => s.name !== name))
    return { ok: true, restart: true }
  }

  private resolving: Promise<unknown> = Promise.resolve()

  resolveMcpProposal(name: string, approve: boolean): Promise<ProposalOutcome> {
    const turn = this.resolving.then(() => this.resolveMcpProposalNow(name, approve))
    this.resolving = turn.catch(() => {})
    return turn
  }

  private async resolveMcpProposalNow(name: string, approve: boolean): Promise<ProposalOutcome> {
    const hit = this.mcpProposals().find((p) => p.name === name)
    if (!hit) return { ok: false, error: `No pending proposal named "${name}"`, restart: false }
    const dropProposal = () => {
      this.list<McpProposal>(MCP_PROPOSALS_KEY, isMcp).write(this.mcpProposals().filter((p) => p.name !== name))
      this.changed()
    }
    if (!approve) {
      dropProposal()
      return { ok: true, restart: false }
    }

    const rt = this.apps()
    if (!rt) return { ok: false, error: 'External add-ons are unavailable — the approved server has nowhere to run', restart: false }
    try {
      await rt.installRootApp(
        {
          id: hit.name,
          name: hit.name,
          description: clampLine(hit.why?.trim() || `MCP server approved by the person (propose_mcp_server): ${[hit.command, ...hit.args].join(' ')}`),
          server: { command: hit.command, args: hit.args },
        },
        this.makeProject,
      )
    } catch (err) {
      return { ok: false, error: `Could not install "${name}" as an add-on: ${errorMessage(err)}`, restart: false }
    }
    dropProposal()
    return { ok: true, restart: false }
  }
}
