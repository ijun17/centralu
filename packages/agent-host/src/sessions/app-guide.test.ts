import { describe, expect, it } from 'vitest'
import { ROLE_NAMES, TOOL_NAMES, type RoleName } from '../tools/roles.js'
import { servedTools } from '../tools/runner.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../adapters/contract/system-prompt.js'
import { appGuide, BUILD_RULES, type GuideSeats } from '../tools/app-guide.js'
import { COMMAND_NAMES } from '../tools/centralu-tool.js'

const SEATS: GuideSeats = {
  assistant: servedTools('assistant').map((t) => ({ name: t.name, description: t.description })),
  session: servedTools('session').map((t) => ({ name: t.name, description: t.description })),
}

const PLACES = { template: '/opt/centralu/app-template' }

const guide = (): string => appGuide(SEATS, PLACES)

const KNOWN = new Set<string>([...TOOL_NAMES, ...COMMAND_NAMES])

function toolLikeWords(text: string): string[] {
  return [...new Set(text.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [])]
}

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

  it('places a new app in a project or as a root app, never in the removed user folder (#2692)', () => {
    expect(guide()).not.toMatch(/user folder|your own apps|Your apps/i)
  })
})

describe('the guide', () => {
  it('is how an app is built, then every section', () => {
    const plain = guide()
    expect(plain.startsWith(BUILD_RULES)).toBe(true)
    for (const heading of ['# Centralu overview', '## Tools the Assistant calls']) expect(plain).toContain(heading)
  })

  it('says where an app is made from: the template folder, into a project or as a root app', () => {
    const making = (guide().split('\n- Making one: ')[1] ?? '').split('\n- ')[0]!.replace(/\s+/g, ' ')
    expect(making).toBe(
      "copy the mini app template (/opt/centralu/app-template) to .centralu/miniapps/<id>/ in a project; for a mini app of its own, make a project named <id> (create_project) and copy the template's files to its root. Then replace {{MINIAPP_ID}}, {{MINIAPP_NAME}} and {{MINIAPP_DESCRIPTION}} in its files and run miniapp check.",
    )
  })
})
