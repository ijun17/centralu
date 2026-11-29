import { describe, expect, it } from 'vitest'
import type { CentraluTools } from '../adapters/contract.js'
import type { Seat } from '../apps/contract.js'
import { APP_GUIDE_TOPICS } from './app-guide.js'
import {
  APP_ACCESS_TOOLS,
  COMMAND_TOOLS,
  COMMANDS_INSTRUCTION,
  assistantInstructions,
  CENTRALU_TOOLS,
  COMPACT_TOOLS,
  AGENT_TOOLS,
  DELEGATE_TOOLS,
  SCOPED_INSTRUCTIONS,
  centraluToolSchemas,
  seatAllows,
  runCentraluTool,
} from './centralu-tools.js'
import { SEATS } from './tool-profiles.js'

/**
 * The guide does not speak of a tool that does not exist (M4 P-4).
 *
 * The app guide is the text the Assistant reads to explain the app to a person, and under M4 it
 * also becomes the first thing an agent building an app reads. That text kept advertising
 * `archive_session` even after the archive feature was removed (58d2335) — if the Assistant
 * trusted it and called the tool, "unknown tool" would come back, and a person would end up being
 * told about a feature that does not exist. The control-rail app's (#81, removed in #97) tools had
 * the opposite problem: it knew about none of them.
 *
 * The per-seat tool list is now generated from the registry, so that side cannot go wrong anymore.
 * What remains at risk is a tool name inside a hand-written sentence. So every word shaped like a
 * tool name (snake_case) is pulled out of the whole text and checked against the registry.
 */

/** app_guide never calls the manager — an empty stub is enough */
const noTools = {} as CentraluTools

async function guide(topic?: string): Promise<string> {
  const r = await runCentraluTool(noTools, 'app_guide', topic ? { topic } : {})
  expect(r.isError).toBeFalsy()
  return r.text
}

async function wholeGuide(): Promise<string> {
  const parts = [await guide()]
  for (const t of APP_GUIDE_TOPICS) parts.push(await guide(t))
  return parts.join('\n')
}

/** Every tool name in the registry, and the sets beside the reader set (#371: ask_project, and the app-access tools; #561: start_agent) */
const KNOWN = new Set<string>([...CENTRALU_TOOLS.map((t) => t.name), ...COMMAND_TOOLS.map((t) => t.name), ...DELEGATE_TOOLS.map((t) => t.name), ...AGENT_TOOLS.map((t) => t.name), ...APP_ACCESS_TOOLS.map((t) => t.name), ...COMPACT_TOOLS.map((t) => t.name)])

function toolLikeWords(text: string): string[] {
  return [...new Set(text.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [])]
}

/** The list section for one seat, within the Assistant topic */
function seatSection(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`)
  expect(start).toBeGreaterThanOrEqual(0)
  const next = text.indexOf('\n## ', start + 1)
  return text.slice(start, next < 0 ? undefined : next)
}

const GUIDE_SEATS: { seat: Seat; heading: string }[] = [
  { seat: SEATS.assistant, heading: 'Tools the Assistant calls' },
  { seat: SEATS.coordinator, heading: 'Tools a coordinating session calls' },
  { seat: SEATS.worker, heading: 'Tools every other session calls' },
]

describe('the app guide speaks only of tools that exist in the registry', () => {
  it('no topic contains a tool name that is not in the registry', async () => {
    const unknown = toolLikeWords(await wholeGuide()).filter((w) => !KNOWN.has(w))
    expect(unknown).toEqual([])
  })

  it('the same holds for the instructions given to the model', () => {
    const text = [assistantInstructions(), COMMANDS_INSTRUCTION, SCOPED_INSTRUCTIONS].join('\n')
    expect(toolLikeWords(text).filter((w) => !KNOWN.has(w))).toEqual([])
  })

  it('every seat lists, without omission, every tool it can call', async () => {
    const text = await guide('assistant')
    for (const { seat, heading } of GUIDE_SEATS) {
      const section = seatSection(text, heading)
      // The guide says what a seat can do, not how its tools are packed: the `resident` tier, as `guideSeats` reads it
      const allowed = CENTRALU_TOOLS.filter((t) => seatAllows(seat, t.name, 'resident')).map((t) => t.name)
      expect(allowed.length).toBeGreaterThan(0)
      expect(allowed.filter((n) => !section.includes(`- ${n}:`))).toEqual([])
    }
  })

  it('says nothing of the removed control rail, its tasks or their foremen (#97)', async () => {
    const text = await wholeGuide()
    expect(text).not.toMatch(/control rail|control_|board_read|board_update|foreman|\btasks?\b/i)
  })
})

/**
 * The topic is an enum in the schema the model is handed (#523). As a free string, with the topics
 * named only in prose (or not at all, in the reader set), the model asked in its own words ("sharing
 * apps between projects") and the first call failed in 4 of 4 measured runs (docs/tool-cost.md §8).
 */
describe("app_guide's topic", () => {
  it("is offered as exactly the guide's topics, on every seat that has the guide", () => {
    const seats = (['assistant', 'coordinator', 'worker'] as const).filter((s) => centraluToolSchemas(SEATS[s]).some((t) => t.name === 'app_guide'))
    expect(seats).toContain('worker')
    expect(seats).toContain('assistant')
    for (const seat of seats) {
      const schema = centraluToolSchemas(SEATS[seat]).find((t) => t.name === 'app_guide')!.inputSchema as {
        properties: { topic: { enum?: string[] } }
        required?: string[]
      }
      expect(schema.properties.topic.enum, seat).toEqual([...APP_GUIDE_TOPICS])
      // Still optional: no topic is the overview and the list
      expect(schema.required ?? [], seat).not.toContain('topic')
    }
  })

  it('reads a topic named in other words as that topic, with the list, and refuses one that names none', async () => {
    const settings = await guide('settings')
    for (const [asked, topic] of [['Session settings', 'settings'], ['approval', 'approvals'], ['sharing apps between projects', 'apps']] as const) {
      const r = await runCentraluTool(noTools, 'app_guide', { topic: asked })
      expect(r.isError, asked).toBeFalsy()
      expect(r.text, asked).toContain(`Read as "${topic}"`)
      expect(r.text, asked).toContain(APP_GUIDE_TOPICS.join(', '))
    }
    expect((await runCentraluTool(noTools, 'app_guide', { topic: 'Session settings' })).text).toContain(settings)
    const none = await runCentraluTool(noTools, 'app_guide', { topic: 'keyboard' })
    expect(none.isError).toBe(true)
    expect(none.text).toContain(APP_GUIDE_TOPICS.join(', '))
  })
})
