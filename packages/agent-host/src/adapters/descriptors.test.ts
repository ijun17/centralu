import { describe, expect, it } from 'vitest'
import { createAdapters } from './registry.js'
import { NO_GIT } from './codex/no-git.test-helpers.js'

const descriptors = [...createAdapters({ git: NO_GIT }).values()].map((a) => a.descriptor)

describe('tool descriptors', () => {
  it('ships at least one adapter', () => {
    expect(descriptors.length).toBeGreaterThan(0)
  })

  it('names each tool once', () => {
    const names = descriptors.map((d) => d.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('keys the registry by the adapter its descriptor names', () => {
    for (const [key, adapter] of createAdapters({ git: NO_GIT })) {
      expect(adapter.descriptor.name).toBe(key)
      expect(adapter.tool).toBe(key)
    }
  })

  it('gives every tool a distinct one-glyph mark', () => {
    const marks = descriptors.map((d) => d.mark)
    expect(new Set(marks).size).toBe(marks.length)
    for (const mark of marks) expect(mark).toHaveLength(1)
  })

  it('gives every tool a label and the two commands that fix it', () => {
    for (const d of descriptors) {
      expect(d.label.trim()).not.toBe('')
      expect(d.install.trim()).not.toBe('')
      expect(d.login.trim()).not.toBe('')
    }
  })

  it('names a page for limit resets only where the vendor shows them (#3478)', () => {
    expect(descriptors.flatMap((d) => (d.limitResetsPage ? [[d.name, d.limitResetsPage.url]] : []))).toEqual([['claude', 'https://claude.ai/settings/usage']])
  })
})

describe('tool surfaces', () => {
  it('every shipped adapter says what its tool offers and what it limits', () => {
    for (const [tool, adapter] of createAdapters({ git: NO_GIT })) {
      expect(adapter.surface.baseline.version, `${tool} has no recorded baseline`).not.toBe('')
      for (const l of adapter.surface.limitations) expect(l.measured.trim(), `${tool} ${l.name}`).not.toBe('')
    }
  })
})

describe('what a tool says about itself', () => {
  it('names a compaction point it takes and how its cache is billed, or neither', () => {
    const said = [...createAdapters({ git: NO_GIT }).values()].map((a) => [a.tool, a.takesCompactPoint, a.cacheBilling])
    expect(said).toEqual([
      ['claude', true, 'anthropic'],
      ['codex', true, 'openai'],
      ['opencode', undefined, undefined],
      ['antigravity', undefined, undefined],
      ['grok', true, undefined],
    ])
  })
})
