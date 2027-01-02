import { describe, expect, it, vi } from 'vitest'
import { realOs } from '../../os/real.js'
import { offeredModels, toModelOptions } from './models.js'
import type { ConfigOption } from './wire.js'

const SAMPLE_1_5_OPTIONS: ConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'gemini-4-argon',
    options: [
      { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
      { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'medium',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  },
]

const ANTIGRAVITY_OPTIONS: ConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'gemini-3.8-flash',
    options: [{ value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  },
]

const OPENCODE_OPTIONS: ConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'opencode/big-pickle',
    options: [
      { value: 'opencode/beam-free', name: 'OpenCode/Beam Free' },
      { value: 'opencode/big-pickle', name: 'OpenCode/Big Pickle' },
    ],
  },
  { id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'build' }, { value: 'plan', name: 'plan' }] },
]

describe('toModelOptions', () => {
  it('returns an empty array when model config option is absent', () => {
    expect(toModelOptions([])).toEqual([])
    expect(toModelOptions([{ id: 'thought_level', category: 'thought_level', type: 'select', options: [] }])).toEqual([])
  })

  it('maps Antigravity 1.5.2 configOptions into ModelOption entries', () => {
    const models = toModelOptions(SAMPLE_1_5_OPTIONS)
    expect(models).toHaveLength(5)
    expect(models[0]).toEqual({
      id: 'gemini-4-argon',
      label: 'Gemini 4 Argon',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      tiers: [],
    })
    expect(models[4]).toEqual({
      id: 'gpt-oss-120b-medium',
      label: 'GPT-OSS 120B (Medium)',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      tiers: [],
    })
  })

  it('maps Antigravity’s configOptions', () => {
    const models = toModelOptions(ANTIGRAVITY_OPTIONS)
    expect(models).toHaveLength(1)
    expect(models[0]).toEqual({
      id: 'gemini-3.8-flash',
      label: 'Gemini 3.8 Flash',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      tiers: [],
    })
  })

  it('maps OpenCode’s models with no effort, and leaves its mode select out', () => {
    expect(toModelOptions(OPENCODE_OPTIONS)).toEqual([
      { id: 'opencode/beam-free', label: 'OpenCode/Beam Free', efforts: [], defaultEffort: null, tiers: [] },
      { id: 'opencode/big-pickle', label: 'OpenCode/Big Pickle', efforts: [], defaultEffort: null, tiers: [] },
    ])
  })

  it('handles options without a thought_level config option', () => {
    const models = toModelOptions([
      {
        id: 'model',
        category: 'model',
        type: 'select',
        options: [{ value: 'model-a' }],
      },
    ])
    expect(models).toEqual([
      {
        id: 'model-a',
        label: 'model-a',
        efforts: [],
        defaultEffort: null,
        tiers: [],
      },
    ])
  })

  it('handles nested option groups in model or thought config', () => {
    const models = toModelOptions([
      {
        id: 'model',
        category: 'model',
        type: 'select',
        options: [{ options: [{ value: 'grouped-model', name: 'Grouped Model' }] }],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        type: 'select',
        options: [{ options: [{ value: 'low' }, { value: 'high' }] }],
      },
    ])
    expect(models).toEqual([
      {
        id: 'grouped-model',
        label: 'Grouped Model',
        efforts: ['low', 'high'],
        defaultEffort: 'low',
        tiers: [],
      },
    ])
  })

  it('deduplicates duplicate models and efforts', () => {
    const models = toModelOptions([
      {
        id: 'model',
        category: 'model',
        type: 'select',
        options: [
          { value: 'dup-model', name: 'First' },
          { value: 'dup-model', name: 'Second' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        type: 'select',
        options: [{ value: 'low' }, { value: 'low' }, { value: 'high' }],
      },
    ])
    expect(models).toHaveLength(1)
    expect(models[0]).toEqual({
      id: 'dup-model',
      label: 'First',
      efforts: ['low', 'high'],
      defaultEffort: 'low',
      tiers: [],
    })
  })
})

describe('offeredModels', () => {
  const { files, paths, env } = realOs()
  const { dirname, join } = paths.path
  const NONE = 'A running session is required to list models'
  let n = 0
  const kept = (version: string | null = '1.19.4') => {
    const cli = { version }
    const file = join(env.temp, `offered-${n++}`, 'opencode.json')
    return { cli, file, at: () => offeredModels(file, async () => cli.version) }
  }
  const ids = async (o: ReturnType<typeof offeredModels>) => (await o.list()).map((m) => m.id)

  it('has no list before a session offered one and none is kept, and says a running session is needed', async () => {
    await expect(kept().at().list()).rejects.toThrow(NONE)
  })

  it('lists what the last session offered', async () => {
    const offered = kept().at()
    await offered.keep(OPENCODE_OPTIONS, '1.19.4')
    expect(await ids(offered)).toEqual(['opencode/beam-free', 'opencode/big-pickle'])
    await offered.keep(ANTIGRAVITY_OPTIONS, '1.19.4')
    expect(await ids(offered)).toEqual(['gemini-3.8-flash'])
  })

  it('keeps the list it has when an update offers no model (a mode change alone)', async () => {
    const offered = kept().at()
    await offered.keep(OPENCODE_OPTIONS, '1.19.4')
    await offered.keep(OPENCODE_OPTIONS.filter((o) => o.id !== 'model'), '1.19.4')
    expect(await ids(offered)).toEqual(['opencode/beam-free', 'opencode/big-pickle'])
  })

  it('has the list after a restart, from the file, for the same CLI version', async () => {
    const k = kept()
    await k.at().keep(OPENCODE_OPTIONS, k.cli.version)
    expect(JSON.parse(files.readFileSync(k.file, 'utf8'))).toMatchObject({ version: '1.19.4' })
    expect(await ids(k.at())).toEqual(['opencode/beam-free', 'opencode/big-pickle'])
  })

  it('writes the file only when the list or the version changed, also after a restart', async () => {
    const k = kept()
    const writes = vi.spyOn(files.promises, 'writeFile')
    try {
      const offered = k.at()
      await offered.keep(OPENCODE_OPTIONS, k.cli.version)
      await offered.keep(OPENCODE_OPTIONS, k.cli.version)
      await k.at().keep(OPENCODE_OPTIONS, k.cli.version)
      expect(writes).toHaveBeenCalledTimes(1)
      k.cli.version = '1.20.0'
      await offered.keep(OPENCODE_OPTIONS, k.cli.version)
      await offered.keep(ANTIGRAVITY_OPTIONS, k.cli.version)
      expect(writes).toHaveBeenCalledTimes(3)
    } finally {
      writes.mockRestore()
    }
  })

  it('writes the same list again on the next session when the last write failed', async () => {
    const k = kept()
    const refused = vi.spyOn(files.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('ENOSPC: simulated'), { code: 'ENOSPC' }))
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const offered = k.at()
      await offered.keep(OPENCODE_OPTIONS, k.cli.version)
      expect(files.existsSync(k.file)).toBe(false)
      expect(said).toHaveBeenCalledWith(expect.stringContaining('ENOSPC'))
      await offered.keep(OPENCODE_OPTIONS, k.cli.version)
      expect(JSON.parse(files.readFileSync(k.file, 'utf8'))).toMatchObject({ version: '1.19.4' })
    } finally {
      refused.mockRestore()
      said.mockRestore()
    }
  })

  it('drops the list once the CLI is another version, kept in memory or on disk', async () => {
    const k = kept()
    const offered = k.at()
    await offered.keep(OPENCODE_OPTIONS, k.cli.version)
    k.cli.version = '1.20.0'
    await expect(offered.list()).rejects.toThrow(NONE)
    await expect(k.at().list()).rejects.toThrow(NONE)
  })

  it('lists the last one offered when no installed version can be read, also after a restart', async () => {
    const k = kept(null)
    await k.at().keep(OPENCODE_OPTIONS, '2.7.0')
    expect(await ids(k.at())).toEqual(['opencode/beam-free', 'opencode/big-pickle'])
    await k.at().keep(ANTIGRAVITY_OPTIONS, null)
    expect(await ids(k.at())).toEqual(['gemini-3.8-flash'])
  })

  it('does not take the list of a session that still runs the older version for the list of the new one', async () => {
    const k = kept('1.20.0')
    const offered = k.at()
    await offered.keep(OPENCODE_OPTIONS, '1.19.4')
    await expect(offered.list()).rejects.toThrow(NONE)
  })

  it('reads a file that is not a model list as none, and says which file', async () => {
    const k = kept()
    files.mkdirSync(dirname(k.file), { recursive: true })
    files.writeFileSync(k.file, 'not json')
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(k.at().list()).rejects.toThrow(NONE)
      expect(said).toHaveBeenCalledWith(expect.stringContaining(k.file))
    } finally {
      said.mockRestore()
    }
  })
})
