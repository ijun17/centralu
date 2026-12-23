import { describe, expect, it } from 'vitest'
import { askUnless, askWhen, declaredRisk, runsUnasked, type RiskTool } from '../packages/agent-host/src/miniapps/rules/tool-risk.js'
import { tools as boardTools } from '../.centralu/apps/project-board/board-tools.mjs'
import { tools as ciTools } from '../.centralu/apps/project-board/ci-tools.mjs'
import { tools as contributeTools } from '../.centralu/apps/project-board/contribute-tools.mjs'
import { tools as decisionTools } from '../.centralu/apps/project-board/decision-tools.mjs'
import { tools as queueTools } from '../.centralu/apps/project-board/queue-tools.mjs'
import { tools as releaseTools } from '../.centralu/apps/project-board/release-tools.mjs'
import { tools as wordsTools } from '../.centralu/apps/project-board/words-tools.mjs'

const ALL = { ...boardTools, ...ciTools, ...contributeTools, ...decisionTools, ...queueTools, ...releaseTools, ...wordsTools } as Record<string, { config: RiskTool }>
const own = { own: true, args: {} } as const

describe("the project board's writes and the cards they raise", () => {
  const local = ['ack', 'unqueue', 'mark_answer_recorded']
  const routine = ['comment', 'file_issue', 'open_pr', 'pre_pr', 'set_item_fields', 'add_item', 'mark_ready', 'rebase_stack']
  const merges = ['queue_merge', 'integrate']

  it('declares the bookkeeping writes local, and the host honours it', () => {
    for (const name of local) {
      const t = ALL[name]!.config
      expect(declaredRisk(t), name).toBe('local')
      expect(runsUnasked(t, { own: false, args: {} }), name).toBe(true)
    }
  })

  it('declares the ordinary pull request and issue writes routine, which run with no card in the project\'s own app only', () => {
    for (const name of routine) {
      const t = ALL[name]!.config
      expect(declaredRisk(t), name).toBe('routine')
      const args = name === 'open_pr' || name === 'pre_pr' ? { skipPrePr: 'a fork' } : {}
      expect(runsUnasked(t, { ...own, args }), name).toBe(true)
      expect(runsUnasked(t, { own: false, args }), name).toBe(false)
    }
  })

  it('still asks for a merge, and for editing a comment: the card is the check on merging your own pull request', () => {
    for (const name of [...merges, 'edit_comment']) {
      const t = ALL[name]!.config
      expect(declaredRisk(t), name).toBeNull()
      expect(runsUnasked(t, { ...own, args: {} }), name).toBe(false)
    }
  })

  it('still asks for release, for editing the private word list, and for a push or a checkout of its own choosing', () => {
    expect(declaredRisk(ALL.release!.config)).toBeNull()
    expect(runsUnasked(ALL.release!.config, { ...own, args: { action: 'tag', confirm: true } })).toBe(false)
    expect(declaredRisk(ALL.edit_private_words!.config)).toBeNull()
    expect(runsUnasked(ALL.edit_private_words!.config, { ...own, args: { remove: ['x'] } })).toBe(false)
    expect(askWhen(ALL.rebase_stack!.config)).toMatchObject({ path: '*' })
    expect(runsUnasked(ALL.rebase_stack!.config, { ...own, args: { pr: 7 } })).toBe(true)
    expect(runsUnasked(ALL.rebase_stack!.config, { ...own, args: { pr: 7, path: 'C:/work/other' } })).toBe(false)
    expect(runsUnasked(ALL.rebase_stack!.config, { ...own, args: { pr: 7, push: true } })).toBe(false)
  })

  it('asks for open_pr unless it runs nothing of the pushed head: pre-pr runs the tests and vitest config of the head outside any sandbox', () => {
    const t = ALL.open_pr!.config
    expect(askUnless(t)).toEqual({ skipPrePr: '*', dryRun: true })
    expect(runsUnasked(t, { ...own, args: { head: 'feature', title: 't' } })).toBe(false)
    expect(runsUnasked(t, { ...own, args: { head: 'feature', prePrExempt: { revert: 'why' } } })).toBe(false)
    expect(runsUnasked(t, { ...own, args: { head: 'feature', skipPrePr: 'a fork' } })).toBe(true)
    expect(runsUnasked(t, { ...own, args: { head: 'feature', dryRun: true } })).toBe(true)
    expect(runsUnasked(t, { ...own, args: { head: 'feature', skipPrePr: 'a fork', path: 'C:/work/other' } })).toBe(false)
  })

  it('asks for pre_pr as for open_pr: it runs pre-pr on the head unless skipPrePr is given (#1886)', () => {
    const t = ALL.pre_pr!.config
    expect(askUnless(t)).toEqual({ skipPrePr: '*' })
    expect(runsUnasked(t, { ...own, args: { pr: 7 } })).toBe(false)
    expect(runsUnasked(t, { ...own, args: { pr: 7, skipPrePr: 'a fork' } })).toBe(true)
    expect(runsUnasked(t, { ...own, args: { pr: 7, skipPrePr: 'a fork', path: 'C:/work/other' } })).toBe(false)
  })

  it('declares nothing on a read, and nothing else is declared', () => {
    const declared = Object.entries(ALL)
      .filter(([, t]) => t.config._meta?.['centralu/risk'] !== undefined)
      .map(([name]) => name)
      .sort()
    expect(declared).toEqual([...local, ...routine].sort())
  })
})
