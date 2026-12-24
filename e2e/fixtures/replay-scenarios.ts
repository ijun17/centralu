import { expect, test, type Page } from '@playwright/test'
import { PermissionPreset, type ToolName } from '@cc/protocol'
import { recordedScenarios, recordingFile, REPLAYED } from '../../packages/agent-host/src/adapters/frames/replay-agent.test-helpers.js'
import { inFolder, loadRecording, type Recording } from '../../packages/agent-host/src/adapters/frames/replay.test-helpers.js'
import { scenariosFor } from '../../packages/agent-host/src/adapters/frames/scenarios.test-helpers.js'
import { CENTRALU_MCP_NAME } from '../../packages/agent-host/src/adapters/contract/tool-contract.js'
import { openFolds } from './folds.js'
import { openSession, type ReplayHost, type ReplayRun, startReplayHost } from './replay-host.js'

type Decision = 'allow' | 'deny' | 'always'

export type Held = {
  steps: ({ kind: 'prompt'; text: string; during?: boolean } | { kind: 'stop'; after?: 'thinking' | 'text' } | { kind: 'restart' })[]
  said: string[]
  order: ('prompt' | 'said')[]
  tools: { name: string; marked?: true }[]
  answers: string[]
  thoughts?: number
  compactions: { before?: number; after?: number }[]
  failure?: string
}

const marked = (server: string): boolean => server === CENTRALU_MCP_NAME || server.startsWith('app-')

function changeCard(item: unknown): string {
  const changes = (item as { changes?: { kind?: { type?: string; move_path?: string | null } }[] }).changes ?? []
  const names = new Set(changes.map(({ kind }) => (kind?.type === 'add' ? 'Create' : kind?.type === 'delete' ? 'Delete' : kind?.move_path ? 'Move' : 'Edit')))
  return names.size === 1 ? [...names][0]! : 'Edit'
}

const HELD: Record<string, (recording: Recording) => Held> = {
  claude: (recording) => {
    const held: Held = { steps: [], said: [], order: [], tools: [], answers: [], compactions: [] }
    let running = false
    let ended = false
    const say = (words: string) => {
      held.said.push(words)
      held.order.push('said')
    }
    const call = (name: string) => held.tools.push(marked(/^mcp__(.+?)__/.exec(name)?.[1] ?? '') ? { name, marked: true } : { name })
    const streamed = new Set<string>()
    let blocks: (string | undefined)[] = []
    const inNote = () => blocks.at(-1) === 'thinking' && blocks.at(-2) === 'thinking'
    let turn = { thought: false, said: false }
    for (const f of recording.frames) {
      if (f.dir === 'exit') {
        ended = true
        continue
      }
      const m = f.msg as { type?: string; subtype?: string; error?: string; parent_tool_use_id?: string | null; message?: { id?: string; content?: { type: string; text?: string; name?: string }[] }; request?: { subtype?: string }; response?: { response?: { updatedInput?: { answers?: Record<string, string> } } }; event?: Record<string, any>; compact_metadata?: { pre_tokens: number; post_tokens: number } } | undefined
      if (!m) continue
      if (f.dir === 'out') {
        if (m.type === 'user') {
          if (ended && held.steps.length > 0) held.steps.push({ kind: 'restart' })
          ended = false
          held.steps.push({ kind: 'prompt', text: (m.message?.content ?? []).map((b) => b.text ?? '').join(''), ...(running ? { during: true } : {}) })
          held.order.push('prompt')
          running = true
          turn = { thought: false, said: false }
        } else if (m.type === 'control_request' && m.request?.subtype === 'interrupt') {
          held.steps.push({ kind: 'stop', ...(turn.thought ? { after: 'thinking' as const } : turn.said ? { after: 'text' as const } : {}) })
        }
        else if (m.type === 'control_response') {
          const answers = (m.response?.response?.updatedInput?.answers ?? {})
          held.answers.push(...Object.values(answers))
        }
      } else if (f.dir === 'in') {
        if (m.type === 'result') running = false
        if (m.type === 'system' && m.subtype === 'compact_boundary') held.compactions.push({ before: m.compact_metadata!.pre_tokens, after: m.compact_metadata!.post_tokens })
        if (m.parent_tool_use_id) continue
        if (m.type === 'assistant' && m.error) held.failure = (m.message?.content ?? []).map((b) => b.text ?? '').join('')
        else if (m.type === 'assistant' && !streamed.has(String(m.message?.id))) {
          for (const b of m.message?.content ?? []) {
            if (b.type === 'text') say(b.text ?? '')
            else if (b.type === 'tool_use') call(String(b.name))
          }
        }
        if (m.type === 'system' && m.subtype === 'thinking_tokens') turn.thought = true
        if (m.type !== 'stream_event') continue
        const e = m.event
        if (e?.type === 'message_start') blocks = []
        if (e?.type === 'content_block_start') blocks.push(e.content_block?.type)
        if (e?.type === 'content_block_start' && e.content_block?.type === 'thinking') turn.thought = true
        if (e?.type === 'content_block_start' && e.content_block?.type === 'text') turn.said = true
        if (e?.type === 'message_start') streamed.add(String(e.message?.id))
        else if (e?.type === 'content_block_start' && (e.content_block?.type === 'text' || inNote())) say('')
        else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') held.said[held.said.length - 1] += String(e.delta.text)
        else if (e?.type === 'content_block_delta' && e.delta?.type === 'thinking_delta' && inNote()) held.said[held.said.length - 1] += String(e.delta.thinking ?? '')
        else if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') call(String(e.content_block.name))
      }
    }
    return held
  },
  codex: (recording) => {
    const held: Held = { steps: [], said: [], order: [], tools: [], answers: [], compactions: [] }
    let running = false
    let ended = false
    let askedToCompact = false
    const blocks = new Map<string, number>()
    const thoughtItems = new Set<string>()
    let thoughtRows = 0
    let rowEnded = true
    const thought = (id: string) => {
      if (thoughtItems.has(id)) return
      thoughtItems.add(id)
      if (rowEnded) thoughtRows++
      rowEnded = false
    }
    let thread: string | undefined
    for (const f of recording.frames) {
      if (f.dir === 'exit') {
        ended = true
        continue
      }
      const m = f.msg as { method?: string; params?: Record<string, any> } | undefined
      if (typeof m?.method !== 'string') continue
      const p = m.params ?? {}
      if (f.dir === 'out') {
        if (m.method === 'initialize' && ended && held.steps.length > 0) held.steps.push({ kind: 'restart' })
        if (m.method === 'initialize') ended = false
        if (m.method === 'turn/start') {
          rowEnded = true
          thread ??= String(p.threadId)
          held.steps.push({ kind: 'prompt', text: (p.input as { text?: string }[]).map((i) => i.text ?? '').join(''), ...(running ? { during: true } : {}) })
          held.order.push('prompt')
          running = true
        } else if (m.method === 'thread/compact/start') {
          if (!askedToCompact) {
            held.steps.push({ kind: 'prompt', text: '/compact' })
            held.order.push('prompt')
          }
          running = true
        } else if (m.method === 'turn/interrupt') held.steps.push({ kind: 'stop' })
        continue
      }
      if (thread && p.threadId && p.threadId !== thread) continue
      const item = p.item as { type: string; id: string; text?: string; server?: string; tool?: string } | undefined
      const endsRow =
        m.method === 'turn/completed' ||
        m.method === 'turn/plan/updated' ||
        m.method === 'error' ||
        (m.method === 'item/agentMessage/delta' && !!p.delta) ||
        (m.method === 'item/started' && !!item && !['reasoning', 'agentMessage', 'userMessage'].includes(item.type))
      if (endsRow) rowEnded = true
      if (m.method === 'turn/completed') running = false
      else if (m.method === 'item/started' && item?.type === 'agentMessage') {
        blocks.set(item.id, held.said.length)
        held.said.push('')
        held.order.push('said')
      } else if (m.method === 'item/agentMessage/delta') held.said[blocks.get(String(p.itemId))!] += String(p.delta)
      else if (m.method === 'item/reasoning/summaryTextDelta' && p.delta) thought(String(p.itemId))
      else if (m.method === 'item/completed' && item?.type === 'reasoning' && ((item as { summary?: string[] }).summary ?? []).some(Boolean)) thought(item.id)
      else if (m.method === 'item/completed' && item?.type === 'agentMessage' && held.said[blocks.get(item.id)!] === '') held.said[blocks.get(item.id)!] = item.text ?? ''
      else if (m.method === 'item/started' && item?.type === 'commandExecution') held.tools.push({ name: 'Bash' })
      else if (m.method === 'item/started' && item?.type === 'fileChange') held.tools.push({ name: changeCard(p.item) })
      else if (m.method === 'item/started' && item?.type === 'mcpToolCall') {
        askedToCompact ||= item.tool === 'compact_self' || (item.tool === 'sessions' && (item as { arguments?: { action?: unknown } }).arguments?.action === 'compact')
        held.tools.push(marked(String(item.server)) ? { name: String(item.tool), marked: true } : { name: String(item.tool) })
      }
      else if (m.method === 'item/completed' && item?.type === 'contextCompaction') held.compactions.push({})
    }
    held.thoughts = thoughtRows
    return held
  },
}

export type Seen = { folds: string[] }

export type Replay = {
  tool: ToolName
  scenario: string
  cards?: Decision[]
  stopAt?: 'thinking' | 'folded'
  shows?(page: Page, held: Held, seen: Seen): Promise<void>
  between?(page: Page, step: number): Promise<void>
}

const text = (s: string) =>
  s
    .replace(/^```.*$/gm, '')
    .replace(/^[\s:|-]*-{3,}[\s:|-]*$/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[|`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const compactionMark = (c: { before?: number; after?: number }): string => {
  const size = (n: number) => `${(n / 1000).toFixed(1)}k`
  return c.before !== undefined && c.after !== undefined ? `Context compacted here · ${size(c.before)} → ${size(c.after)}` : 'Earlier messages were compacted here'
}

const POLL = { timeout: 15_000, intervals: [50, 100, 250] }

const MARK = '<mark>'

const approvals = (page: Page) => page.getByTestId('msg-approval-log').allInnerTexts().then((rows) => rows.map(text))
const folds = (page: Page) => page.getByTestId('fold-line').allInnerTexts().then((rows) => rows.map(text))

type Answers = { cards: Decision[]; picks: string[] }

async function settled(page: Page, answers: Answers): Promise<void> {
  const card = page.getByTestId('approval-card')
  const question = page.getByTestId('question-card')
  for (;;) {
    await expect.poll(async () => ((await card.count()) + (await question.count()) > 0 ? 'card' : (await page.getByTestId('turn-state').count()) === 0 ? 'idle' : 'busy'), POLL).not.toBe('busy')
    if ((await question.count()) > 0) {
      const pick = answers.picks.shift()
      if (!pick) throw new Error(`a card asked ${await question.innerText()} and the recording holds no answer to it`)
      await question.getByTestId('question-option').filter({ hasText: pick }).first().click({ timeout: 10_000 })
      await expect(question).toHaveCount(0)
      continue
    }
    if ((await card.count()) === 0) return
    const decision = answers.cards.shift()
    const detail = await card.getByTestId('approval-detail').innerText()
    if (!decision) throw new Error(`a card asked for ${detail} and the entry has no answer for it`)
    await card.getByTestId(`approve-${decision}`).click({ timeout: 10_000 })
    await expect(card.filter({ hasText: detail })).toHaveCount(0)
  }
}

async function play(page: Page, replay: Replay, held: Held, run: ReplayRun): Promise<void> {
  const answers: Answers = { cards: [...(replay.cards ?? [])], picks: [...held.answers] }
  const input = page.getByTestId('prompt-input')
  for (const [i, step] of held.steps.entries()) {
    if (step.kind === 'stop') {
      const cue = {
        thinking: step.after === 'text' ? page.getByTestId('msg-assistant') : page.getByTestId('turn-label').filter({ hasText: 'Thinking' }),
        folded: page.getByTestId('tool-card-toggle').or(page.getByTestId('fold-line')),
      }[replay.stopAt ?? 'thinking']
      await expect(cue.first()).toBeVisible()
      await page.getByTestId('turn-stop').press('Enter', { timeout: 10_000 })
      await settled(page, answers)
      continue
    }
    if (step.kind === 'restart') {
      const started = run.starts()
      await page.getByTestId('restart-session').click()
      await expect.poll(() => run.starts(), POLL).toBe(started + 1)
      await expect(page.getByTestId('restart-spinning')).toHaveCount(0)
      continue
    }
    await input.fill(step.text)
    if (step.text.startsWith('/')) await input.press('Enter')
    await input.press('Enter')
    const next = held.steps[i + 1]
    if (next?.kind !== 'stop' && !(next?.kind === 'prompt' && next.during)) await settled(page, answers)
    await replay.between?.(page, i)
  }
  expect(answers, 'every answer the entry and the recording hold was asked for').toEqual({ cards: [], picks: [] })
}

async function expectPane(page: Page, held: Held): Promise<Seen> {
  const seen: Seen = { folds: [] }
  const prompts = held.steps.flatMap((s) => (s.kind === 'prompt' ? [s.text] : []))
  const words = [...held.said]
  const bubbles = held.order.map((kind) => (kind === 'prompt' ? prompts.shift()! : words.shift()!)).map(text).filter(Boolean)
  await expect.poll(async () => (await page.locator('[data-testid=msg-user] [data-mine-bubble], [data-testid=msg-assistant]').allInnerTexts()).map(text), POLL).toEqual(bubbles)
  const counted = (word: string) => async () => (await page.getByTestId('fold-summary').allInnerTexts()).reduce((n, t) => n + Number(new RegExp(`(\\d+) ${word}s?\\b`).exec(t)?.[1] ?? 0), 0)
  if (held.tools.length > 0) {
    await expect(page.getByTestId('tool-card')).toHaveCount(0)
    await expect.poll(counted('tool'), POLL).toBe(held.tools.length)
  }
  if (held.thoughts !== undefined) await expect.poll(counted('thought'), POLL).toBe(held.thoughts)
  seen.folds = await folds(page)
  if (held.tools.length > 0) await openFolds(page)
  const cards = page.getByTestId('tool-card')
  await expect
    .poll(() => cards.evaluateAll((els, mark) => els.map((e) => (e.querySelector('[data-testid=centralu-call-mark]') ? mark : (e.querySelector('[data-testid=tool-card-toggle] > span:first-child')?.textContent ?? ''))), MARK), POLL)
    .toEqual(held.tools.map((t) => (t.marked ? MARK : t.name)))
  await expect(page.getByTestId('centralu-call-mark')).toHaveCount(held.tools.filter((t) => t.marked).length)
  await expect.poll(async () => (await page.getByTestId('msg-mark').filter({ hasText: /compacted/i }).allInnerTexts()).map(text), POLL).toEqual(held.compactions.map(compactionMark))
  return seen
}

const oneLongAnswer: Replay['shows'] = async (page) => {
  await expect(page.getByTestId('msg-assistant')).toHaveCount(1)
  expect(text(await page.getByTestId('msg-assistant').innerText())).toMatch(/^1 2 3 .* 149 150$/)
}

const stopped: Replay['shows'] = async (page) => {
  await expect(page.getByTestId('msg-mark')).toHaveCount(0)
  await expect(page.getByTestId('turn-state')).toHaveCount(0)
}

async function cardTexts(page: Page): Promise<string[]> {
  for (const toggle of await page.getByTestId('tool-card-toggle').all()) await toggle.click()
  return (await page.getByTestId('tool-card').allInnerTexts()).map(text)
}

const failure = async (page: Page) => (await page.locator('[data-testid="msg-mark"][data-mark="failed"]').allInnerTexts()).map(text)

export const REPLAYS: Replay[] = [
  {
    tool: 'claude',
    scenario: 'basic',
    cards: ['allow'],
    async shows(page, _held, seen) {
      expect(seen.folds).toEqual(['1 tool'])
      expect(await approvals(page)).toEqual([expect.stringMatching(/^Allowed · .*probe\.txt/)])
    },
  },
  {
    tool: 'claude',
    scenario: 'tools',
    cards: ['allow', 'allow'],
    async shows(page, _held, seen) {
      expect(await approvals(page)).toEqual([expect.stringMatching(/^Allowed · .*note\.txt/), 'Allowed · touch tools-done.txt'])
      expect(seen.folds).toEqual(['2 tools', '1 tool'])
    },
  },
  {
    tool: 'claude',
    scenario: 'approval',
    cards: ['allow', 'deny', 'always'],
    async shows(page, held, seen) {
      expect(await approvals(page)).toEqual(['Allowed · touch probe-1.txt', 'Denied · touch probe-2.txt', 'Allowed · touch probe-3.txt'])
      expect(seen.folds.filter((f) => / failed$/.test(f))).toEqual(['1 tool 1 failed'])
      expect(held.steps.filter((s) => s.kind === 'prompt')).toHaveLength(4)
      expect((await cardTexts(page)).filter((c) => c.includes('touch probe-3.txt'))).toHaveLength(2)
      expect((await approvals(page)).filter((a) => a.includes('probe-3'))).toHaveLength(1)
    },
  },
  {
    tool: 'claude',
    scenario: 'big-output',
    shows: oneLongAnswer,
  },
  { tool: 'claude', scenario: 'interrupt', shows: stopped },
  {
    tool: 'claude',
    scenario: 'interrupt-tool',
    stopAt: 'folded',
    async shows(page, held, seen) {
      expect(seen.folds).toEqual(['1 tool 1 failed'])
      await stopped(page, held, seen)
    },
  },
  { tool: 'claude', scenario: 'compact' },
  {
    tool: 'claude',
    scenario: 'failed',
    async shows(page, held) {
      expect(text(await page.getByTestId('msg-mark').innerText())).toBe(text(held.failure!))
      await expect(page.getByTestId('msg-assistant')).toHaveCount(0)
      await expect(page.getByTestId('stop-note')).toBeVisible()
    },
  },
  { tool: 'claude', scenario: 'files' },
  { tool: 'claude', scenario: 'die' },
  { tool: 'claude', scenario: 'background' },
  { tool: 'claude', scenario: 'queued' },
  { tool: 'claude', scenario: 'resume' },
  { tool: 'claude', scenario: 'background-open' },
  { tool: 'claude', scenario: 'background-poll' },
  { tool: 'claude', scenario: 'background-agent' },
  {
    tool: 'claude',
    scenario: 'centralu-agents',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Recall', 'Read session', 'Start agent'])
    },
  },
  {
    tool: 'claude',
    scenario: 'centralu-compact',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Compact self'])
    },
  },
  {
    tool: 'claude',
    scenario: 'centralu-mail',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(["Mail","Sent mail"])
    },
  },
  { tool: 'claude', scenario: 'image' },
  { tool: 'claude', scenario: 'long-output' },
  {
    tool: 'claude',
    scenario: 'markdown',
    async shows(page, held) {
      const markdown = held.said[0]!
      const count = (pattern: RegExp) => (markdown.match(pattern) ?? []).length
      const drawn = await page.getByTestId('msg-assistant').evaluate((el) => ({ headings: el.querySelectorAll('h1,h2,h3,h4,h5,h6').length, items: el.querySelectorAll('li').length, blocks: el.querySelectorAll('pre').length, rows: el.querySelectorAll('tr').length }))
      expect(drawn).toEqual({ headings: count(/^#{1,6} /gm), items: count(/^\s*[-*+] /gm), blocks: count(/^```/gm) / 2, rows: count(/^\|/gm) - 1 })
    },
  },
  {
    tool: 'claude',
    scenario: 'mcp-app',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Find mini apps', 'Mini app', 'Called a mini app'])
    },
  },
  {
    tool: 'claude',
    scenario: 'plan',
    cards: ['allow'],
    async shows(page) {
      expect((await approvals(page))[0]).toMatch(/^Allowed · ExitPlanMode \{"plan":"# Plan/)
    },
  },
  { tool: 'claude', scenario: 'powershell' },
  {
    tool: 'claude',
    scenario: 'centralu-agent',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Start agent'])
    },
  },
  {
    tool: 'claude',
    scenario: 'centralu-failed',
    async shows(page, _held, seen) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Read session'])
      expect(seen.folds).toEqual(['1 tool 1 failed'])
    },
  },
  {
    tool: 'claude',
    scenario: 'centralu-session',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Start agent', 'Sent mail', 'Agent session', 'Agent session'])
    },
  },
  {
    tool: 'claude',
    scenario: 'centralu-start-elsewhere',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Started a session'])
    },
  },
  { tool: 'claude', scenario: 'mcp-call' },
  { tool: 'claude', scenario: 'thinking' },
  { tool: 'claude', scenario: 'progress-note' },
  { tool: 'claude', scenario: 'todo' },
  { tool: 'claude', scenario: 'web' },
  { tool: 'claude', scenario: 'question' },
  { tool: 'claude', scenario: 'subagent' },
  {
    tool: 'claude',
    scenario: 'permission-denied',
    async shows(page, _held, seen) {
      expect(seen.folds).toEqual(['1 thought · 1 tool 1 failed'])
      await expect(page.getByTestId('msg-mark')).toHaveCount(0)
    },
  },
  {
    tool: 'claude',
    scenario: 'tool-error',
    async shows(page, _held, seen) {
      expect(seen.folds).toEqual(['2 tools 2 failed'])
      await expect(page.getByTestId('msg-mark')).toHaveCount(0)
    },
  },
  {
    tool: 'codex',
    scenario: 'basic',
    async shows(page, _held, seen) {
      expect(seen.folds).toEqual(['1 thought', '1 tool'])
      expect(await approvals(page)).toEqual([])
    },
  },
  {
    tool: 'codex',
    scenario: 'approval',
    cards: ['allow', 'deny', 'always'],
    async shows(page, _held, seen) {
      expect(await approvals(page)).toEqual([expect.stringMatching(/^Allowed · .*touch probe-1\.txt'?$/), expect.stringMatching(/^Denied · .*touch probe-2\.txt'?$/), expect.stringMatching(/^Allowed · .*touch probe-3\.txt \.'?$/)])
      expect(seen.folds.map((f) => f.replace(/\d+ thoughts? · /, '')).filter((f) => f.includes('tool'))).toEqual(['1 tool', '1 tool 1 failed', '1 tool', '1 tool'])
    },
  },
  { tool: 'codex', scenario: 'big-output', shows: oneLongAnswer },
  { tool: 'codex', scenario: 'interrupt', stopAt: 'folded', shows: stopped },
  { tool: 'codex', scenario: 'queued' },
  { tool: 'codex', scenario: 'subagents-v2' },
  {
    tool: 'codex',
    scenario: 'failed',
    async shows(page) {
      const model = scenariosFor('codex').find((s) => s.name === 'failed')!.model!
      for (const toggle of await page.getByTestId('mark-toggle').all()) await toggle.click()
      const marks = page.getByTestId('msg-mark')
      await expect(marks).toHaveCount(2)
      await expect(marks.nth(0)).toContainText(`Model metadata for ${model} not found`)
      await expect(marks.nth(1)).toContainText(`Codex refused the model ${model}`)
      await expect(page.getByTestId('stop-note')).toBeVisible()
    },
  },
  {
    tool: 'codex',
    scenario: 'long-command',
    async shows(page, _held, seen) {
      expect(seen.folds).toEqual(['1 tool'])
      expect(await cardTexts(page)).toEqual([expect.stringContaining('long-done')])
    },
  },
  {
    tool: 'codex',
    scenario: 'command-failed',
    async shows(page, _held, seen) {
      expect(seen.folds).toEqual(['1 tool 1 failed'])
      expect(await cardTexts(page)).toEqual([expect.stringContaining('No such file or directory')])
      expect(await failure(page)).toEqual([])
    },
  },
  {
    tool: 'codex',
    scenario: 'long-output',
    async shows(page) {
      const [card] = await cardTexts(page)
      expect(card).toMatch(/^Bash .*seq 1 3000' 1 2 3 4 5 .* 100 /)
      expect(card).not.toContain(' 2999 ')
    },
  },
  {
    tool: 'codex',
    scenario: 'mcp-call',
    async shows(page) {
      expect(await cardTexts(page)).toEqual([expect.stringMatching(/^ping probe: ping pong$/)])
    },
  },
  {
    tool: 'codex',
    scenario: 'files',
    async shows(page) {
      expect(await cardTexts(page)).toEqual([expect.stringMatching(/^Create \S*gone\.txt/), expect.stringMatching(/^Delete \S*gone\.txt/)])
    },
  },
  {
    tool: 'codex',
    scenario: 'background-kept',
    async between(page, step) {
      if (step === 0) await expect(page.getByTestId('background-badge')).toHaveAttribute('data-count', '1', POLL)
    },
    async shows(page) {
      expect(await cardTexts(page)).toEqual([expect.stringContaining('kept-done')])
      await expect(page.getByTestId('background-badge')).toHaveCount(0, POLL)
    },
  },
  { tool: 'codex', scenario: 'compact' },
  {
    tool: 'codex',
    scenario: 'die',
    async shows(page) {
      expect(await failure(page)).toEqual([expect.stringContaining('codex app-server exited')])
      await expect(page.getByTestId('stop-note')).toBeVisible()
    },
  },
  { tool: 'codex', scenario: 'resume' },
  { tool: 'codex', scenario: 'resume-interrupted', stopAt: 'folded', shows: stopped },
  {
    tool: 'codex',
    scenario: 'resume-failed',
    async shows(page) {
      expect(await failure(page)).toHaveLength(1)
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-read',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Read session', 'Read session'])
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-mail',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Read session', 'Sent mail', 'Mail'])
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-compact',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Compact self'])
      expect((await cardTexts(page))[0]).toContain('over 100k tokens')
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-agent-session',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Start agent', 'Agent session', 'Agent session'])
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-agent-stop',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Start agent', 'Agent session', 'Agent session'])
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-start-elsewhere',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Started a session'])
      await expect(page.getByTestId('centralu-call-failed')).toHaveCount(1)
    },
  },
  {
    tool: 'codex',
    scenario: 'centralu-agent',
    async shows(page) {
      expect(await page.getByTestId('centralu-call-label').allInnerTexts()).toEqual(['Start agent'])
      expect((await cardTexts(page))[0]).toContain('answered, as JSON: "pong"')
      await expect(page.getByTestId('tool-card-title')).toContainText('task: Reply with exactly: pong')
    },
  },
]

const NOT_PLAYED: Record<string, string> = {
  'claude/steered': 'its second input is a mail the host hands over during the turn; the replay host has no other session to send it, and mail-order.test plays it through the host to the order of the lines',
  'claude/steered-stopped': 'its second input is a mail the host hands over during the turn; the replay host has no other session to send it, and mail-order.test plays it through the host to the one line it shows',
  'claude/interrupt-approval': 'the screen has no Stop while a card is open: the person answers the card, which the approval scenario plays',
  'claude/question-declined': 'the screen has no Stop while a question card is open: it is answered by an option or by words, which the question scenario plays',
  'codex/interrupt-approval': 'the screen has no Stop while a card is open: the person answers the card, which the approval scenario plays',
  'codex/centralu-wake': 'the second turn is started by the host from a mail that another session answers with; the replay host has no other session to send it, and the words typed as a person would be drawn as theirs, not as a mail',
  'codex/centralu-compact-real': 'the host starts the compaction (thread/compact/start) after the agent calls Centralu\'s compact_self, and a replay host never serves that call (the bridge is the recording host\'s); playing it would mean typing /compact, which draws a bubble the real session never draws, and the host-started compaction would go unexercised',
  'codex/goal-set':
    "no turn runs: the person's two steps are /goal commands, which the adapter sends as thread/goal/set and thread/goal/clear and answers in the chat with confirmation lines of its own words, which the recording does not hold, and the goal is cleared before Codex starts a turn for it; the adapter replay test plays it and checks the goal listed as background work, then gone",
  'codex/sign-in-revoked':
    "its first process is a usage read the host starts on its own, not a session's, and the replay host gives a session one process; its turn then ends in the sign-in refusal, whose screen is the failed scenario's error mark, and the adapter replay test plays both processes to not_logged_in",
  'codex/rate-limited':
    "its turn ends in the 429 error the host retries after 30 s, so a replay would end the session before that retry starts a turn the recording does not hold; the screen it would leave is the failed scenario's error mark, and the adapter replay test and turn-continue.test play it to that error and the retry notice's words",
}

const everyScenario = (): string[] => [...new Set(REPLAYED.flatMap((row) => recordedScenarios(row)))]

const replayTest = test.extend<object, { replayHost: ReplayHost }>({
  replayHost: [
    async ({}, use) => {
      const host = await startReplayHost(everyScenario())
      try {
        await use(host)
      } finally {
        await host.cleanup()
      }
    },
    { scope: 'worker', timeout: 60_000 },
  ],
})

export function replayTests(): void {
  test('every recording has an entry, or a reason why none is played', () => {
    const recorded = REPLAYED.flatMap((row) => recordedScenarios(row).map((name) => `${row.tool}/${name}`))
    const accounted = [...REPLAYS.map((r) => `${r.tool}/${r.scenario}`), ...Object.keys(NOT_PLAYED)]
    expect(recorded.filter((r) => !accounted.includes(r)), 'recordings with no entry in REPLAYS and no reason in NOT_PLAYED').toEqual([])
    expect(accounted.filter((a) => !recorded.includes(a)), 'entries and reasons of recordings that are not there').toEqual([])
  })

  for (const replay of REPLAYS) {
    replayTest(`${replay.tool} ${replay.scenario}: the pane shows what the recording holds`, async ({ page, replayHost: host }) => {
      test.setTimeout(120_000)
      const row = REPLAYED.find((r) => r.tool === replay.tool)!
      const recording = loadRecording(recordingFile(row, replay.scenario))
      const run = host.run()
      const held = inFolder(HELD[replay.tool]!(recording), host.folder(replay.scenario))
      let sessionId: string | undefined
      try {
        await page.setViewportSize({ width: 1280, height: 3000 })
        await page.goto('/')
        const preset = PermissionPreset.safeParse(recording.header.preset)
        sessionId = await openSession(page, host, replay.scenario, replay.tool, preset.success ? preset.data : (scenariosFor(replay.tool).find((s) => s.name === replay.scenario)?.preset ?? 'ask'))
        await play(page, replay, held, run)
        const seen = await expectPane(page, held)
        await replay.shows?.(page, held, seen)
        await expect.poll(() => run.toTheEnd(), POLL).toBe(true)
      } catch (err) {
        console.log(`--- host stderr ---
${run.stderr()}`)
        throw err
      } finally {
        if (sessionId) await run.end(sessionId).catch(() => undefined)
      }
      expect(run.problems()).toEqual([])
    })
  }
}
