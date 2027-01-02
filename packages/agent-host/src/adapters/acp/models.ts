import { errorMessage, ModelOption } from '@cc/protocol'
import { z } from 'zod'
import { asObj, tryParseJson } from '../../kernel/json-value.js'
import { dataRoot } from '../../data-dir.js'
import { NO_SESSION_FOR_MODELS } from '../contract.js'
import { realOs } from '../../os/real.js'
import { writeFileWholeAsync } from '../../os/write-file-whole.js'
import type { ConfigOption } from './wire.js'

export const modelOptionOf = (options: readonly ConfigOption[]): ConfigOption | undefined => options.find((c) => c.id === 'model' || c.category === 'model')

export const effortOptionOf = (options: readonly ConfigOption[]): ConfigOption | undefined =>
  options.find((c) => c.category === 'thought_level' || c.id === 'thought_level')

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

const currentOf = (option: ConfigOption | undefined): string | null => (typeof option?.currentValue === 'string' ? option.currentValue : null)

export const currentModelOf = (options: readonly ConfigOption[]): string | null => currentOf(modelOptionOf(options))

export const currentEffortOf = (options: readonly ConfigOption[]): string | null => currentOf(effortOptionOf(options))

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

const SavedModels = z.object({ version: z.string().nullable(), models: z.array(ModelOption).min(1) })
type SavedModels = z.infer<typeof SavedModels>

export const modelsFile = (agent: string): string => realOs().paths.path.join(dataRoot(), 'acp-models', `${agent}.json`)

export function offeredModels(
  file: string,
  installed: () => Promise<string | null>,
): { keep: (options: readonly ConfigOption[], version: string | null) => Promise<void>; list(): Promise<ModelOption[]> } {
  const offered = new Map<string | null, SavedModels>()
  let latest: SavedModels | undefined
  let onDisk: string | null | undefined
  return {
    async keep(options, version) {
      const models = toModelOptions(options)
      if (models.length === 0) return
      latest = { version, models }
      offered.set(version, latest)
      const text = `${JSON.stringify(latest)}\n`
      const { files, paths } = realOs()
      try {
        onDisk ??= await files.promises.readFile(file, 'utf8').catch(() => null)
        if (text === onDisk) return
        await files.promises.mkdir(paths.path.dirname(file), { recursive: true })
        await writeFileWholeAsync(files, file, text)
        onDisk = text
      } catch (err) {
        console.error(`[models] could not keep the model list in ${file}: ${errorMessage(err)}`)
      }
    },
    async list() {
      const now = await installed()
      const kept = (now === null ? latest : offered.get(now)) ?? (await readSaved(file))
      if (kept && (now === null || kept.version === now)) return kept.models
      throw new Error(NO_SESSION_FOR_MODELS)
    },
  }
}

async function readSaved(file: string): Promise<SavedModels | null> {
  const text = await realOs().files.promises.readFile(file, 'utf8').catch(() => null)
  if (text === null) return null
  const read = SavedModels.safeParse(tryParseJson(text))
  if (!read.success) console.error(`[models] ${file} is not a model list; it is written again when a session opens`)
  return read.success ? read.data : null
}
