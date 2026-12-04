import { describe, expect, it } from 'vitest'
import { ROLE_NAMES, TOOL_NAMES, type RoleName } from '../tools/roles.js'
import { servedTools } from '../tools/runner.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../tools/system-prompt.js'
import { APP_GUIDE_TOPICS, appGuide, type GuideSeats } from './app-guide.js'
import { BUILD_RULES } from './app-builder.js'
import { COMMAND_NAMES } from '../tools/centralu-tool.js'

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
 * The per-role tool list is generated from the role table, so that side cannot go wrong anymore.
 * What remains at risk is a command name inside a hand-written sentence. So every word shaped like
 * one (snake_case) is pulled out of the whole text and checked against the tools and commands.
 */

/** The tools each role is served, as the host hands them to the guide */
const SEATS: GuideSeats = {
  assistant: servedTools('assistant').map((t) => ({ name: t.name, description: t.description })),
  session: servedTools('session').map((t) => ({ name: t.name, description: t.description })),
}

function guide(topic?: string, building: string | null = null): string {
  const r = appGuide(topic, SEATS, building)
  expect(r.isError).toBeFalsy()
  return r.text
}

const wholeGuide = () => [guide(), ...APP_GUIDE_TOPICS.map((t) => guide(t))].join('\n')

/** Every tool and every command of the `centralu` tool */
const KNOWN = new Set<string>([...TOOL_NAMES, ...COMMAND_NAMES])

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

const HEADINGS: Record<RoleName, string> = { assistant: 'Tools the Assistant calls', session: 'Tools every other session calls' }

describe('the app guide speaks only of tools that exist', () => {
  it('no topic contains a command name that is not one', () => {
    const unknown = toolLikeWords(wholeGuide()).filter((w) => !KNOWN.has(w))
    expect(unknown).toEqual([])
  })

  it('the same holds for the system prompt every session is told', () => {
    const text = [SHARED_PROMPT, ASSISTANT_PROMPT, BUILD_RULES].join('\n')
    expect(toolLikeWords(text).filter((w) => !KNOWN.has(w))).toEqual([])
  })

  it('every role lists, without omission, every tool it is served, and no other', () => {
    const text = guide('assistant')
    for (const role of ROLE_NAMES) {
      const section = seatSection(text, HEADINGS[role])
      const served = servedTools(role).map((t) => t.name)
      expect(served.length).toBeGreaterThan(0)
      expect(served.filter((n) => !section.includes(`- ${n}:`)), role).toEqual([])
      expect(TOOL_NAMES.filter((n) => !served.includes(n) && section.includes(`- ${n}:`)), role).toEqual([])
    }
  })

  it('says nothing of the removed control rail, its tasks or their foremen (#97)', () => {
    expect(wholeGuide()).not.toMatch(/control rail|control_|board_read|board_update|foreman|\btasks?\b/i)
  })
})

describe('the guide with no topic', () => {
  it('starts with how an app is built, after which app a builder builds, then the overview and the topics', () => {
    const plain = guide()
    expect(plain.startsWith(BUILD_RULES)).toBe(true)
    expect(plain).toContain('# Centralu overview')
    expect(plain).toContain(`Other topics: ${APP_GUIDE_TOPICS.filter((t) => t !== 'overview').join(', ')}`)
    const builder = guide(undefined, 'You are the session that builds the Centralu app "Timer" (id timer).')
    expect(builder).toBe(`You are the session that builds the Centralu app "Timer" (id timer).\n\n${plain}`)
    // A topic is that section alone, without the building rules
    expect(guide('settings')).not.toContain(BUILD_RULES)
  })
})

describe("the guide's topic", () => {
  it('reads a topic named in other words as that topic, with the list, and refuses one that names none', () => {
    const settings = guide('settings')
    for (const [asked, topic] of [['Session settings', 'settings'], ['approval', 'approvals'], ['sharing apps between projects', 'apps']] as const) {
      const r = appGuide(asked, SEATS)
      expect(r.isError, asked).toBeFalsy()
      expect(r.text, asked).toContain(`Read as "${topic}"`)
      expect(r.text, asked).toContain(APP_GUIDE_TOPICS.join(', '))
    }
    expect(appGuide('Session settings', SEATS).text).toContain(settings)
    const none = appGuide('keyboard', SEATS)
    expect(none.isError).toBe(true)
    expect(none.text).toContain(APP_GUIDE_TOPICS.join(', '))
  })
})
