import { APP_SLUG, oneLineText, type AgentDifficulty, type AgentModels, type PermissionPreset, type ToolDefaults } from '@cc/protocol'

/** The pure part of starting an agent (#561): the ceiling, the preset rule and the names */

/**
 * The default ceiling under safe/normal (auto has none; prefs.agentCeiling overrides either).
 * How many children started with start_agent may run at once in one project, counted over every session of the
 * project. A child counts while a turn the parent gave it is running; one the person took over, or one at rest, does
 * not. Four: enough for a parent to fan work out to Claude and Codex side by side, few enough that one runaway
 * parent (or a planted instruction it read) cannot fill the machine and the person's usage before they notice.
 */
export const AGENT_CEILING = 4

/** The presets, lowest first (#1525 put `edits` between `normal` and `auto`) */
const PRESET_RANK: Record<PermissionPreset, number> = { safe: 0, normal: 1, edits: 2, auto: 3 }

/** The lowest of these presets (none: `auto`, the identity) */
export function lowestPreset(...presets: readonly PermissionPreset[]): PermissionPreset {
  return presets.reduce<PermissionPreset>((low, p) => (PRESET_RANK[p] < PRESET_RANK[low] ? p : low), 'auto')
}

/** Whether a session under `child` may act for a session under `parent`: never with more than the parent's own permissions */
export function presetWithin(child: PermissionPreset, parent: PermissionPreset): boolean {
  return PRESET_RANK[child] <= PRESET_RANK[parent]
}

/**
 * The model and effort a child starts on (#107, #729): a model the caller named (its effort, else the remembered one for
 * that model); else a difficulty's model the person chose in Settings (`difficulty` returned so the card says so); else the
 * project's remembered choice; else the tool's default. A difficulty with no model chosen falls through, and `fellBack`
 * says so (#2350).
 */
export function agentChoice(
  asked: { model?: string; effort?: string; difficulty?: AgentDifficulty },
  remembered: ToolDefaults | undefined,
  byDifficulty: AgentModels[string] | undefined,
  toolLabel: string,
  /** What runs when no model is settled here: the tool's default, or for a linked machine's child, what that machine picks */
  noModel = `${toolLabel}'s default model`,
): { model?: string; effort?: string; difficulty?: AgentDifficulty; fellBack?: string } {
  const picked = !asked.model && asked.difficulty ? byDifficulty?.[asked.difficulty] : undefined
  if (picked) {
    const effort = asked.effort ?? picked.effort
    return { model: picked.model, ...(effort ? { effort } : {}), difficulty: asked.difficulty }
  }
  const model = asked.model ?? remembered?.model ?? undefined
  const effort = asked.effort ?? (!asked.model || asked.model === remembered?.model ? (remembered?.effort ?? undefined) : undefined)
  const fellBack = !asked.model && asked.difficulty
    ? `no ${asked.difficulty} model is set for ${toolLabel}; it runs on ${model ? `"${model}"` : noModel}`
    : undefined
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fellBack ? { fellBack } : {}) }
}

/**
 * The branch of a child's new worktree when the caller names none (#561 part 2): the job's first words (or its given
 * name, #861) as a slug under Centralu's prefix, with a few characters of the id so two children never collide.
 * At most 40 characters after the prefix, cut at a word (#861), so siblings' branches stay told apart.
 */
export function agentBranch(task: string, id: string, max = 35): string {
  const full = task
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  let slug = full.slice(0, max)
  // Not inside a word, unless the first word is longer than the whole
  if (full.length > max && full[max] !== '-' && slug.includes('-')) slug = slug.slice(0, slug.lastIndexOf('-'))
  slug = slug.replace(/-+$/, '')
  return `${APP_SLUG}/${slug || 'agent'}-${id.replace(/[^a-z0-9]/gi, '').slice(0, 4).toLowerCase()}`
}

/** The name a child starts with: its task's first words, like a session the person starts with a message */
export function agentName(task: string, max = 48): string {
  return oneLineText(task, max) || 'Agent'
}

/** The words two names are compared by (#861): letters and digits, case and width folded */
function nameWords(text: string): { word: string; at: number }[] {
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ word: m[0].normalize('NFKC').toLowerCase(), at: m.index }))
}

/** A sibling's words as its name carries them: one named by its branch loses Centralu's prefix and its id */
function siblingWords(name: string): string[] {
  const words = nameWords(name).map((w) => w.word)
  return name.startsWith(`${APP_SLUG}/`) ? words.slice(1, -1) : words
}

/**
 * A child's task from the first word that tells it apart from its siblings (#861), for its name and branch. A caller
 * starting several children tends to open every task the same way ("Round 4 refactor of Centralu, area C …"), and
 * names made from the first words then all read alike. The leading words a task shares with a sibling's name (the
 * caller's other children, by the name they carry now) are left out when there are at least two of them and
 * something is left. The task stays whole for the child; only its name and branch skip them.
 */
export function distinguishingText(task: string, siblings: readonly string[]): string {
  const text = oneLineText(task)
  const words = nameWords(text)
  let shared = 0
  for (const name of siblings) {
    const theirs = siblingWords(name)
    let n = 0
    while (n < words.length && n < theirs.length && words[n]!.word === theirs[n]) n++
    shared = Math.max(shared, n)
  }
  if (shared < 2 || shared >= words.length) return text
  return text.slice(words[shared]!.at)
}

/** The short name a caller gave (#861), on one line and at most 40 characters; absent when it gave none */
export function givenAgentName(name: string | undefined): string | undefined {
  const flat = oneLineText(name ?? '')
  return flat ? oneLineText(flat, 40) : undefined
}
