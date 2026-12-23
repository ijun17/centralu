import type { ModelOption } from '@cc/protocol'
import { z } from 'zod'
import { tryParseJson } from '../../kernel/json-value.js'
import { KeptModel, keptModels, listedModels } from '../acp/models.js'
import type { ConfigOption } from '../acp/wire.js'
import { toolNotInstalled } from '../core/tool-process.js'
import { readCachedAgyModels, writeCachedAgyModels, type AgyHome } from './agent-files.js'
import type { AgyArchive } from './release.js'
import type { AgySetup } from './setup.js'

export const AGY_BASELINE_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tiers: [],
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tiers: [],
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tiers: [],
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tiers: [],
  },
  {
    id: 'gpt-oss-120b-medium',
    label: 'GPT-OSS 120B (Medium)',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tiers: [],
  },
]

export async function readAgyModels(home: AgyHome): Promise<KeptModel[]> {
  return z.array(KeptModel).safeParse(tryParseJson((await readCachedAgyModels(home)) ?? '')).data ?? []
}

export async function saveAgyModels(home: AgyHome, options: readonly ConfigOption[], ofNewSession: boolean): Promise<void> {
  const models = keptModels(options, ofNewSession, await readAgyModels(home))
  if (models.length === 0) return
  await writeCachedAgyModels(home, `${JSON.stringify(models, null, 2)}\n`)
}

export async function listAgyModels(
  home: AgyHome,
  archive: AgyArchive | null,
  setup: AgySetup,
  signedOut: () => Error,
  label: string,
  install?: string,
): Promise<ModelOption[]> {
  if (!archive || !setup.installed()) {
    throw toolNotInstalled(label, install)
  }
  if (setup.current().state !== 'ready') {
    throw signedOut()
  }
  const saved = await readAgyModels(home)
  return saved.length > 0 ? listedModels(saved) : [...AGY_BASELINE_MODELS]
}
