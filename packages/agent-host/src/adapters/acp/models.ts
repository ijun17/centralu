import { errorMessage, ModelOption } from '@cc/protocol'
import { z } from 'zod'
import { asObj, tryParseJson } from '../../json-value.js'
import { realOs } from '../../os/real.js'
import { writeFileWholeAsync } from '../../os/write-file-whole.js'
import type { ConfigOption } from './wire.js'

/** The config option that picks a session's model (`session/set_config_option`), by its id or category */
export const modelOptionOf = (options: readonly ConfigOption[]): ConfigOption | undefined => options.find((c) => c.id === 'model' || c.category === 'model')

/** The one that picks its effort: Antigravity 1.4 named it `thinking_level`, 1.5 `thought_level` */
export const effortOptionOf = (options: readonly ConfigOption[]): ConfigOption | undefined =>
  options.find((c) => c.category === 'thought_level' || c.id === 'thought_level' || c.id === 'thinking_level')

/** A select's values, its groups flattened */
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

/** The models a session's config options offer, each with the session's efforts (ACP has no efforts per model) */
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

/** The list as kept on disk, with the CLI version that offered it: an updated CLI's sessions may offer others */
const SavedModels = z.object({ version: z.string(), models: z.array(ModelOption).min(1) })

/**
 * The models a tool's sessions last offered, for a tool whose own model command lists models its sessions refuse
 * (OpenCode 1.19.4: `opencode models` named three that `set_config_option` answered "model not found"). Fed by
 * `AcpToolShape.onConfigOptions`, kept in `file` so the menu has it before a session opens after a restart, and only
 * for the CLI `version()` says is installed. One list for every project, though a project's own provider settings can
 * add models (a list per project would need the project in `agents.models`): a pick its session refuses is put back on
 * screen (`AcpWire.putBackSettings`)
 */
export function offeredModels(
  file: string,
  version: () => Promise<string | null>,
): { onConfigOptions(options: readonly ConfigOption[]): Promise<void>; list(): Promise<ModelOption[]> } {
  let latest: { models: ModelOption[]; version: Promise<string | null> } | null = null
  /** The file's text as last read or written: every session's open offers the list again, mostly unchanged */
  let onDisk: string | null | undefined
  return {
    /** Resolves once the list is kept on disk (or could not be) */
    async onConfigOptions(options) {
      const models = toModelOptions(options)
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
          // Whole, so a host reading it while another writes never sees half a list
          await writeFileWholeAsync(files, file, text)
          onDisk = text
        })
        .catch((err: unknown) => console.error(`[models] could not keep the model list in ${file}: ${errorMessage(err)}`))
    },
    async list() {
      const now = await version()
      if (now && latest && (await latest.version) === now) return latest.models
      const saved = now ? await readSaved(file) : null
      if (saved?.version === now) return saved.models
      // The words Claude's list uses, which also comes from a running session only
      throw new Error('A running session is required to list models')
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
