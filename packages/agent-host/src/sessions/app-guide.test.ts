import { describe, expect, it } from 'vitest'
import { ROLE_NAMES, TOOL_NAMES, type RoleName } from '../tools/roles.js'
import { servedTools } from '../tools/runner.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../adapters/contract/system-prompt.js'
import { appGuide, BUILD_RULES, type GuideSeats } from '../tools/app-guide.js'
import { COMMAND_NAMES } from '../tools/centralu-tool.js'

/**
 * The guide does not speak of a tool that does not exist (M4 P-4).
 *
 * The app guide is the text the Assistant reads to explain the app to a person, and under M4 it
 * also becomes the first thing an agent that builds an app reads. That text kept advertising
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

const PLACES = { template: '/opt/centralu/app-template', userApps: '/home/me/.centralu/apps' }

const guide = (): string => appGuide(SEATS, PLACES)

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
    const unknown = toolLikeWords(guide()).filter((w) => !KNOWN.has(w))
    expect(unknown).toEqual([])
  })

  it('the same holds for the system prompt every session is told', () => {
    const text = [SHARED_PROMPT, ASSISTANT_PROMPT, BUILD_RULES].join('\n')
    expect(toolLikeWords(text).filter((w) => !KNOWN.has(w))).toEqual([])
  })

  it('every role lists, without omission, every tool it is served, and no other', () => {
    const text = guide()
    for (const role of ROLE_NAMES) {
      const section = seatSection(text, HEADINGS[role])
      const served = servedTools(role).map((t) => t.name)
      expect(served.length).toBeGreaterThan(0)
      expect(served.filter((n) => !section.includes(`- ${n}:`)), role).toEqual([])
      expect(TOOL_NAMES.filter((n) => !served.includes(n) && section.includes(`- ${n}:`)), role).toEqual([])
    }
  })

  it('says nothing of the removed control rail, its tasks or their foremen (#97)', () => {
    expect(guide()).not.toMatch(/control rail|control_|board_read|board_update|foreman|\btasks?\b/i)
  })
})

describe('the guide', () => {
  it('is how an app is built, then every section (design §3 guide)', () => {
    const plain = guide()
    expect(plain.startsWith(BUILD_RULES)).toBe(true)
    for (const heading of ['# Centralu overview', '## Tools the Assistant calls']) expect(plain).toContain(heading)
  })

  it('says where an app is made from: the template folder and the user apps folder it is handed', () => {
    const making = (guide().split('\n- Making one: ')[1] ?? '').split('\n- ')[0]!.replace(/\s+/g, ' ')
    expect(making).toBe(
      'copy the app template (/opt/centralu/app-template) to .centralu/apps/<id>/ in a project, or to /home/me/.centralu/apps/<id>/ for your own, replace {{APP_ID}}, {{APP_NAME}} and {{APP_DESCRIPTION}} in its files, then run app check.',
    )
  })
})
