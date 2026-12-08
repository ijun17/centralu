import { errorMessage } from '@cc/protocol'
import type { ExternalApps, HostApps } from '../../apps/port.js'
import type { SettingsRecords } from '../../dev-services/store/settings.js'
import { readJsonObjects } from '../../kernel/json.js'

/** One line of app description — within the manifest's cap (2000 characters), so a long command
 * does not turn into the wrong app */
const clampLine = (text: string): string => (text.length > 500 ? `${text.slice(0, 499)}…` : text)

/** The app_setting key where the Assistant's MCP proposal list lives (propose_mcp_server flow) */
const MCP_PROPOSALS_KEY = 'assistant_mcp_proposals'
/**
 * The **old** directory of approved MCP servers (before M4 A-7): approved servers live as apps in the user folder, and this key
 * is read only by the migration (migrateApprovedMcpServers), never loaded into an adapter.
 */
const LEGACY_MCP_SERVERS_KEY = 'orchestrator_mcp_servers'

/** Assistant skills (#71) — live in the DB, not as files (a worker can write files but cannot
 * write to the DB) */
const SKILL_PROPOSALS_KEY = 'assistant_skill_proposals'
const SKILLS_KEY = 'assistant_skills'
/** Skill budget (the answer to #71's open question): cap count and length so it does not erode the
 * system prompt */
const SKILL_MAX_COUNT = 10
const SKILL_MAX_CHARS = 2_000

const isText = (v: unknown): v is string => typeof v === 'string'
const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText)

/** A list kept in one app_settings row, read the way another build may have left it (#384, `readJsonObjects`) */
const storedList = readJsonObjects

export type McpProposal = { name: string; command: string; args: string[]; why?: string }
export type Skill = { name: string; content: string; why?: string }

/**
 * Why a proposal was refused, which the tool words: a server name the apps' rule refuses (`error`: its words), a name an installed
 * app, an approved skill or a waiting proposal has, a skill name outside the rule, empty or too long content, or a full skill list
 */
export type ProposalRefused =
  | { why: 'serverName'; error: string }
  | { why: 'installed' | 'skillExists' | 'pending'; name: string }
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

/** A proposal answer, plus whether the caller has to restart the Assistant **after** it (the
 * change is already saved by then) */
export type ProposalOutcome = ProposalResult & { restart: boolean }

/**
 * The Assistant's MCP-server and skill proposals (#71, M4 A-7): proposing, the person's answer,
 * the approved skills, and the one-time move of previously approved servers into apps.
 *
 * It never restarts anything itself — an answer that changes what the Assistant runs with says
 * so in `restart`, and the session manager does the restart.
 */
export class AssistantProposals {
  constructor(
    private readonly store: Pick<SettingsRecords, 'appSetting' | 'setAppSetting' | 'deleteAppSetting' | 'list'>,
    /** The external app runtime, or undefined on a host without one */
    private readonly apps: () => ExternalApps | undefined,
    private readonly proposedMcpServerNameError: HostApps['proposedMcpServerNameError'],
    /**
     * Called after a proposal list changed (a proposal saved, approved or dismissed), once the change is saved.
     * The host turns it into the `assistant_proposals_changed` event, so a screen re-reads after the write, not
     * after a guess about which tool call made it (#703).
     */
    private readonly changed: () => void = () => {},
  ) {}

  /**
   * One of the lists, as a row another build reads and rewrites too (#384, `listSetting`): an element this build
   * cannot read is kept when the list is written back, and a row that is not a list is set aside before it is replaced
   */
  private list<T extends object>(key: string, has: (x: Record<string, unknown>) => boolean) {
    return this.store.list<T>(key, has)
  }

  /** MCP server proposals waiting on the person's approval */
  mcpProposals(): { name: string; command: string; args: string[]; why?: string }[] {
    return this.list<McpProposal>(MCP_PROPOSALS_KEY, isMcp).read()
  }

  /** Saves an MCP server proposal (propose_mcp_server), nothing more: a server is arbitrary command execution, so only the person's approval installs it and restarts the Assistant */
  proposeMcpServer(spec: McpProposal): ProposalAnswer {
    /*
     * The naming rule is **deliberately different** from the skill naming rule right below (#93).
     * A skill name is only ever used as a subheading in the role prompt, but an MCP server name
     * becomes a tool prefix, and that prefix is the basis on which an approval exception is
     * checked — the same letters carry a different weight. An `app-` prefix is blocked right here,
     * since that namespace belongs to external apps (M4 A-5, proposedMcpServerNameError).
     */
    const nameError = this.proposedMcpServerNameError(spec.name)
    if (nameError) return { ok: false, refused: { why: 'serverName', error: nameError } }
    // Once approved, it becomes the user-folder app `<name>` (M4 A-7): it cannot take an existing user app's id either. Overwriting one is exactly swapping out a command
    if (this.userAppExists(spec.name)) return { ok: false, refused: { why: 'installed', name: spec.name } }
    /*
     * A pending proposal is never replaced (#838). The person approves by name, and approval installs what is stored when the
     * button is pressed: a second proposal under the same name, made while the first one was on screen, would swap the command
     * the person was reading for one they never saw. To change it, the person dismisses it first.
     */
    if (this.mcpProposals().some((p) => p.name === spec.name)) return { ok: false, refused: { why: 'pending', name: spec.name } }
    const proposals = this.mcpProposals()
    proposals.push({ name: spec.name, command: spec.command, args: spec.args, why: spec.why })
    this.list<McpProposal>(MCP_PROPOSALS_KEY, isMcp).write(proposals)
    this.changed()
    return { ok: true }
  }

  /** Saves a skill proposal (propose_skill, #71), nothing more: a skill is standing instruction to the Assistant, kept in the database no worker session writes, and has no effect until the person approves it */
  proposeSkill(spec: Skill): ProposalAnswer {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(spec.name)) return { ok: false, refused: { why: 'skillName' } }
    if (!spec.content.trim()) return { ok: false, refused: { why: 'empty' } }
    if (spec.content.length > SKILL_MAX_CHARS) return { ok: false, refused: { why: 'tooLong', length: spec.content.length, max: SKILL_MAX_CHARS } }
    if (this.assistantSkills().some((s) => s.name === spec.name)) return { ok: false, refused: { why: 'skillExists', name: spec.name } }
    if (this.assistantSkills().length >= SKILL_MAX_COUNT) return { ok: false, refused: { why: 'full', max: SKILL_MAX_COUNT } }
    // Never replaced while pending (#838): approval saves what is stored when the person presses it, by name
    if (this.skillProposals().some((p) => p.name === spec.name)) return { ok: false, refused: { why: 'pending', name: spec.name } }
    const proposals = this.skillProposals()
    proposals.push({ name: spec.name, content: spec.content, why: spec.why })
    this.list<Skill>(SKILL_PROPOSALS_KEY, isSkill).write(proposals)
    this.changed()
    return { ok: true }
  }

  /** Does an app with this id already exist in the user folder — that is the slot an approved MCP server
   * lands in (even a broken manifest still occupies its slot) */
  private userAppExists(id: string): boolean {
    return !!this.apps()?.list().some((a) => a.projectId === null && a.appId === id)
  }

  /**
   * Approved MCP servers from the old directory (before M4 A-7) — read only by the migration.
   * A malformed entry is filtered out right here: there is nothing to migrate for an entry when it is unclear
   * what it would even launch.
   */
  private legacyMcpServers(): { name: string; command: string; args: string[] }[] {
    return storedList(this.store.appSetting(LEGACY_MCP_SERVERS_KEY), isMcp)
  }

  /**
   * Migrates a previously approved MCP server into a user-folder app (M4 A-7); runs once, when the runtime is received
   * (startup). **Idempotent no matter how many times it runs:** `installUserApp` returns the existing app if one for the same
   * server already exists, so an interrupted migration run again at the next startup never creates a duplicate and never
   * touches an already-migrated app. **Only entries that migrated are removed from the old key.** One that failed stays and is
   * retried on every startup, logging the reason: a name that cannot become an app id (like `centralu`, approved before #93,
   * which a built-in server shadowed so it never ran), or an id where a different app already exists (an app the person built
   * is never overwritten). A leftover entry is never loaded anywhere. Once everything migrates, the key is deleted.
   */
  migrateApprovedMcpServers(rt: ExternalApps): void {
    const legacy = this.legacyMcpServers()
    if (legacy.length === 0) {
      if (this.store.appSetting(LEGACY_MCP_SERVERS_KEY) !== null) this.store.deleteAppSetting(LEGACY_MCP_SERVERS_KEY)
      return
    }
    const left: typeof legacy = []
    for (const s of legacy) {
      try {
        rt.installUserApp({
          id: s.name,
          name: s.name,
          description: clampLine(`Previously approved MCP server (propose_mcp_server): ${[s.command, ...s.args].join(' ')}`),
          server: { command: s.command, args: s.args },
        })
      } catch (err) {
        left.push(s)
        console.error(`[apps] approved MCP server "${s.name}" was not moved into an app: ${errorMessage(err)}`)
      }
    }
    if (left.length === 0) this.store.deleteAppSetting(LEGACY_MCP_SERVERS_KEY)
    else this.store.setAppSetting(LEGACY_MCP_SERVERS_KEY, JSON.stringify(left))
    const moved = legacy.length - left.length
    if (moved > 0) console.error(`[apps] ${moved} approved MCP server(s) moved into user-folder apps`)
  }

  /** Skill proposals waiting on the person's approval (#71) */
  skillProposals(): { name: string; content: string; why?: string }[] {
    return this.list<Skill>(SKILL_PROPOSALS_KEY, isSkill).read()
  }

  /** Skills that have been approved and loaded into the Assistant's role prompt (#71) */
  assistantSkills(): { name: string; content: string }[] {
    return this.list<Skill>(SKILLS_KEY, isSkill).read()
  }

  /** The person's answer to a skill proposal (#71) — if approved, it is saved and the Assistant is
   * restarted */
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
    // After both writes, so a screen that reads on the announcement sees the proposal gone and the skill saved
    this.changed()
    return { ok: true, restart: true }
  }

  /** Deletes a skill (the answer to #71's open question: a skill that can only be added, never removed, is
   * worse than none at all) */
  deleteAssistantSkill(name: string): ProposalOutcome {
    const skills = this.assistantSkills()
    if (!skills.some((s) => s.name === name)) return { ok: false, error: `No skill named "${name}"`, restart: false }
    this.list<Skill>(SKILLS_KEY, isSkill).write(skills.filter((s) => s.name !== name))
    // If a deleted skill stayed in the prompt, the deletion would be a lie — it is swapped in immediately
    return { ok: true, restart: true }
  }

  /**
   * The person's answer to a proposal (propose -> one-click approval -> the app installs, usable at once). If approved, the
   * server becomes **a viewless app in the user folder** (M4 A-7, decision 8): calls go through the broker (visibility, run
   * log), it comes up only when first needed and goes back down when idle, and it can be removed from the list (`apps.remove`).
   * A user-folder app is attached to the Assistant (decision 4), so in a session the `app` tool names it `<name>` (#2231).
   * Nothing restarts: the Assistant's `app` tool counts its apps at each call, on every CLI, so the app is callable on its next
   * call (#2231). If the app fails to be created, the proposal is left in place: the person can see why and reject it.
   */
  resolveMcpProposal(name: string, approve: boolean): ProposalOutcome {
    const proposals = this.mcpProposals()
    const hit = proposals.find((p) => p.name === name)
    if (!hit) return { ok: false, error: `No pending proposal named "${name}"`, restart: false }
    const dropProposal = () => {
      this.list<McpProposal>(MCP_PROPOSALS_KEY, isMcp).write(proposals.filter((p) => p.name !== name))
      this.changed()
    }
    if (!approve) {
      dropProposal()
      return { ok: true, restart: false }
    }

    const rt = this.apps()
    if (!rt) return { ok: false, error: 'External apps are unavailable — the approved server has nowhere to run', restart: false }
    try {
      rt.installUserApp({
        id: hit.name,
        name: hit.name,
        description: clampLine(hit.why?.trim() || `MCP server approved by the person (propose_mcp_server): ${[hit.command, ...hit.args].join(' ')}`),
        server: { command: hit.command, args: hit.args },
      })
    } catch (err) {
      return { ok: false, error: `Could not install "${name}" as an app: ${errorMessage(err)}`, restart: false }
    }
    dropProposal()
    return { ok: true, restart: false }
  }
}
