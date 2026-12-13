import { AgentDifficulty, APP_SLUG, listedModel, oneLineText, type AgentModels, type ModelOption, type ToolDefaults, displayName } from '@cc/protocol'

const HIGHEST_FIRST = [...AgentDifficulty.options].reverse()

export type SameModel = (a: string, b: string) => boolean
const sameId: SameModel = (a, b) => a.toLowerCase() === b.toLowerCase()

export function sameByList(models: readonly ModelOption[] | undefined): SameModel | undefined {
  if (!models?.length) return undefined
  const key = (name: string) => {
    const m = listedModel(models, name) ?? models.find((x) => sameId(x.id, name))
    return (m?.resolved ?? m?.id ?? name).toLowerCase()
  }
  return (a, b) => key(a) === key(b)
}

export function agentChoice(
  asked: { model?: string; effort?: string; difficulty?: AgentDifficulty },
  remembered: ToolDefaults | undefined,
  byDifficulty: AgentModels[string] | undefined,
  toolLabel: string,
  noModel = `${toolLabel}'s default model`,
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

export function agentBranch(task: string, id: string, max = 35): string {
  const full = task
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  let slug = full.slice(0, max)
  if (full.length > max && full[max] !== '-' && slug.includes('-')) slug = slug.slice(0, slug.lastIndexOf('-'))
  slug = slug.replace(/-+$/, '')
  return `${APP_SLUG}/${slug || 'agent'}-${id.replace(/[^a-z0-9]/gi, '').slice(0, 4).toLowerCase()}`
}

export function agentName(task: string, max = 48): string {
  return oneLineText(task, max) || 'Agent'
}

function nameWords(text: string): { word: string; at: number }[] {
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ word: m[0].normalize('NFKC').toLowerCase(), at: m.index }))
}

function siblingWords(name: string): string[] {
  const words = nameWords(name).map((w) => w.word)
  return name.startsWith(`${APP_SLUG}/`) ? words.slice(1, -1) : words
}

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

export function givenAgentName(name: string | undefined): string | undefined {
  return displayName(name ?? '', 40) || undefined
}
