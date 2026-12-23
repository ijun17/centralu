import { errorMessage, ModelOption } from '@cc/protocol'
import { z } from 'zod'
import { asObj, tryParseJson } from '../../kernel/json-value.js'
import { NO_SESSION_FOR_MODELS } from '../contract.js'
import { realOs } from '../../os/real.js'
import { writeFileWholeAsync } from '../../os/write-file-whole.js'
import type { ConfigOption } from './wire.js'

export const modelOptionOf = (options: readonly ConfigOption[]): ConfigOption | undefined => options.find((c) => c.id === 'model' || c.category === 'model')

export const effortOptionOf = (options: readonly ConfigOption[]): ConfigOption | undefined =>
  options.find((c) => c.category === 'thought_level' || c.id === 'thought_level' || c.id === 'thinking_level')

const currentOf = (option: ConfigOption | undefined): string | null => (typeof option?.currentValue === 'string' ? option.currentValue : null)

export const currentModelOf = (options: readonly ConfigOption[]): string | null => currentOf(modelOptionOf(options))

export const currentEffortOf = (options: readonly ConfigOption[]): string | null => currentOf(effortOptionOf(options))

function selectValues(options: ConfigOption['options']): { value: string; name?: string }[] {
  if (!Array.isArray(options)) return []
  const out: { value: string; name?: string }[] = []
  const add = (raw: unknown) => {
    const opt = asObj(raw)
    if (typeof opt.value === 'string') out.push({ value: opt.value, ...(typeof opt.name === 'string' ? { name: opt.name } : {}) })
  }
  for (const raw of options) {
    const group = asObj(raw)
    if (Array.isArray(group.options)) group.options.forEach(add)
    else add(raw)
  }
  return out
}

export function toModelOptions(configOptions: readonly ConfigOption[]): ModelOption[] {
  const modelOpt = modelOptionOf(configOptions)
  if (!modelOpt) return []
  const thoughtOpt = effortOptionOf(configOptions)
  const efforts = [...new Set(selectValues(thoughtOpt?.options).map((o) => o.value))]
  const current = thoughtOpt?.currentValue
  const defaultEffort = typeof current === 'string' && efforts.includes(current) ? current : efforts.includes('medium') ? 'medium' : (efforts[0] ?? null)
  const seen = new Set<string>()
  const result: ModelOption[] = []
  for (const item of selectValues(modelOpt.options)) {
    if (seen.has(item.value)) continue
    seen.add(item.value)
    result.push({ id: item.value, label: item.name || item.value, efforts: [...efforts], defaultEffort, tiers: [] })
  }
  return result
}

export const KeptModel = ModelOption.extend({ newSessionEffort: z.string().nullable().optional() })
export type KeptModel = z.infer<typeof KeptModel>

export type NewSessionSettings = { model: string; effort: string | null }

export function newSessionOf(models: readonly KeptModel[]): NewSessionSettings | null {
  const model = models.find((m) => m.newSessionEffort !== undefined)
  return model ? { model: model.id, effort: model.newSessionEffort ?? null } : null
}

export function keptModels(options: readonly ConfigOption[], ofNewSession: boolean, before: readonly KeptModel[]): KeptModel[] {
  const start = ofNewSession ? { model: currentModelOf(options), effort: currentEffortOf(options) } : newSessionOf(before)
  return toModelOptions(options).map((m) => (m.id === start?.model ? { ...m, newSessionEffort: start.effort } : m))
}

export const listedModels = (models: readonly KeptModel[]): ModelOption[] => z.array(ModelOption).parse(models)

const SavedModels = z.object({ version: z.string(), models: z.array(KeptModel).min(1) })

export function offeredModels(
  file: string,
  version: () => Promise<string | null>,
): { onConfigOptions: (options: readonly ConfigOption[], ofNewSession?: boolean) => Promise<void>; newSession: () => Promise<NewSessionSettings | null>; list: () => Promise<ModelOption[]> } {
  let latest: { models: KeptModel[]; version: Promise<string | null> } | null = null
  let onDisk: string | null | undefined
  let keeping: Promise<void> = Promise.resolve()
  const known = async (): Promise<KeptModel[]> => {
    const saved = latest ? null : await readSaved(file)
    return latest?.models ?? saved?.models ?? []
  }
  const keep = async (options: readonly ConfigOption[], ofNewSession: boolean): Promise<void> => {
    const models = keptModels(options, ofNewSession, await known())
    if (models.length === 0) return
    const offered = { models, version: version() }
    latest = offered
    await offered.version
      .then(async (v) => {
        if (!v) return
        const text = `${JSON.stringify({ version: v, models })}\n`
        const { files, paths } = realOs()
        onDisk ??= await files.promises.readFile(file, 'utf8').catch(() => null)
        if (text === onDisk) return
        await files.promises.mkdir(paths.path.dirname(file), { recursive: true })
        await writeFileWholeAsync(files, file, text)
        onDisk = text
      })
      .catch((err: unknown) => console.error(`[models] could not keep the model list in ${file}: ${errorMessage(err)}`))
  }
  return {
    onConfigOptions: (options, ofNewSession = false) => (keeping = keeping.then(() => keep(options, ofNewSession))),
    async newSession() {
      return newSessionOf(await known())
    },
    async list() {
      const now = await version()
      if (now && latest && (await latest.version) === now) return listedModels(latest.models)
      const saved = now ? await readSaved(file) : null
      if (saved?.version === now) return listedModels(saved.models)
      throw new Error(NO_SESSION_FOR_MODELS)
    },
  }
}

async function readSaved(file: string): Promise<z.infer<typeof SavedModels> | null> {
  const text = await realOs().files.promises.readFile(file, 'utf8').catch(() => null)
  if (text === null) return null
  const read = SavedModels.safeParse(tryParseJson(text))
  if (!read.success) console.error(`[models] ${file} is not a model list; it is written again when a session opens`)
  return read.success ? read.data : null
}
