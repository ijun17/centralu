import { AgentDifficulty, APP_SLUG, listedModel, oneLineText, type AgentModels, type ModelOption, type ToolDefaults, displayName } from '@cc/protocol'
import { START_AGENT_MODEL_CHECK_MS } from './start-agent-terms.js'

/** The pure part of starting an agent (#561): the names and the model a child starts on */

/** Highest first: when several difficulties name one model with different efforts, the highest one's is the person's (#2265) */
const HIGHEST_FIRST = [...AgentDifficulty.options].reverse()

export type SameModel = (a: string, b: string) => boolean
const sameId: SameModel = (a, b) => a.toLowerCase() === b.toLowerCase()

/**
 * Whether two names are one model by a tool's list (#2265): an alias (`opus`) and the id it resolves to now
 * (`claude-opus-5-5`, `ModelOption.resolved`) are. Undefined with no list: `agentChoice` then compares ids ignoring case
 */
export function sameByList(models: readonly ModelOption[] | undefined): SameModel | undefined {
  if (!models?.length) return undefined
  const key = (name: string) => {
    const m = listedModel(models, name) ?? models.find((x) => sameId(x.id, name))
    return (m?.resolved ?? m?.id ?? name).toLowerCase()
  }
  return (a, b) => key(a) === key(b)
}

/**
 * The comparison `agentChoice` needs for a start (#2265): by `tool`'s list, read within the check's bound (#660), only for a
 * model named without an effort, the one case that compares names; otherwise none is read and nothing waits
 */
export async function sameModelFor(
  asked: { model?: string; effort?: string },
  tool: string,
  modelsWithin: (tool: string, ms: number) => Promise<{ models: ModelOption[] } | null>,
): Promise<SameModel | undefined> {
  return asked.model && !asked.effort ? sameByList((await modelsWithin(tool, START_AGENT_MODEL_CHECK_MS))?.models) : undefined
}

/**
 * The model and effort a child starts on (#107, #729): a model the caller named (its effort; else, when a Settings
 * difficulty names that model, that setting's effort or none, #2265; else the remembered one for that model); else a difficulty's model the person
 * chose in Settings (`difficulty` returned so the card says so); else the project's remembered choice; else the tool's
 * default. A difficulty with no model chosen falls through, and `fellBack` says so (#2350).
 */
export function agentChoice(
  asked: { model?: string; effort?: string; difficulty?: AgentDifficulty },
  remembered: ToolDefaults | undefined,
  byDifficulty: AgentModels[string] | undefined,
  toolLabel: string,
  /** What runs when no model is settled here: the tool's default, or for a linked machine's child, what that machine picks */
  noModel = `${toolLabel}'s default model`,
  /** Whether two names are one model: by the tool's list where it is at hand (`sameByList`), else ids ignoring case */
  same: SameModel = sameId,
): { model?: string; effort?: string; difficulty?: AgentDifficulty; fellBack?: string } {
  const picked = !asked.model && asked.difficulty ? byDifficulty?.[asked.difficulty] : undefined
  if (picked) {
    const effort = asked.effort ?? picked.effort
    return { model: picked.model, ...(effort ? { effort } : {}), difficulty: asked.difficulty }
  }
  const model = asked.model ?? remembered?.model ?? undefined
  const named = asked.model
  const set = named ? HIGHEST_FIRST.map((d) => byDifficulty?.[d]).find((c) => !!c && same(c.model, named)) : undefined
  const effort = asked.effort ?? (set ? set.effort : !named || (remembered?.model && same(remembered.model, named)) ? (remembered?.effort ?? undefined) : undefined)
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
  return displayName(name ?? '', 40) || undefined
}
