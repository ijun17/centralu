import { describe, expect, it } from 'vitest'
import type { Seat } from '../apps/contract.js'
import {
  AGENT_BUDGET_CHARS,
  AGENT_TOOLS,
  APP_ACCESS_BUDGET_CHARS,
  APP_ACCESS_TOOLS,
  APP_BUDGET_CHARS,
  APP_TOOLS,
  CENTRALU_TOOLS,
  COMMAND_TOOLS,
  COMPACT_TOOLS,
  DELEGATE_BUDGET_CHARS,
  DELEGATE_TOOLS,
  MAIL_TOOLS,
  READER_TOOLS,
  RESIDENT_BUDGET_CHARS,
  UPDATES_BUDGET_CHARS,
} from './tool-definitions.js'
import { SEATS } from './tool-profiles.js'
import { CHILD_WITHHOLDS, commandsFor, has, RARE_TIERS, residentBudget, seatAllows, toolDefsFor, type Grant } from './tool-seats.js'

const NAMES = [
  ...new Set([...CENTRALU_TOOLS, ...READER_TOOLS, ...DELEGATE_TOOLS, ...AGENT_TOOLS, ...APP_ACCESS_TOOLS, ...APP_TOOLS, ...MAIL_TOOLS, ...COMPACT_TOOLS, ...COMMAND_TOOLS].map((t) => t.name)),
  'no_such_tool',
]
const ALL: readonly (readonly [string, Seat])[] = Object.entries(SEATS)
const GRANTS: readonly Grant[] = ['directing', 'commands', 'members', 'check', 'reads', 'updates', 'delegate', 'agents', 'mail', 'appAccess', 'apps', 'compact']

describe('what a seat is shown and what it may call are one answer (#2633)', () => {
  it('seatAllows says yes exactly for the tools toolDefsFor shows, for every seat, tier and name', () => {
    const differ: string[] = []
    for (const [label, seat] of ALL) {
      for (const tier of RARE_TIERS) {
        const shown = new Set(toolDefsFor(seat, tier).map((t) => t.name))
        for (const name of NAMES) if (seatAllows(seat, name, tier) !== shown.has(name)) differ.push(`${label} ${tier} ${name}`)
      }
    }
    expect(differ).toEqual([])
  })

  it('a rare command is shown and callable by its name only in the resident tier, and the command tools only in the commands tier', () => {
    for (const tier of RARE_TIERS) {
      expect(seatAllows(SEATS.assistant, 'usage_history', tier), tier).toBe(tier === 'resident')
      expect(seatAllows(SEATS.assistant, 'centralu_run', tier), tier).toBe(tier === 'commands')
    }
  })

  it('a name no seat was given is refused, the Assistant included', () => {
    for (const [label, seat] of ALL) expect(seatAllows(seat, 'no_such_tool', 'resident'), label).toBe(false)
  })
})

describe('the grants table: each grant held by the seats it names and by no other', () => {
  const HELD: Record<keyof typeof SEATS, readonly Grant[]> = {
    assistant: ['directing', 'commands', 'agents', 'mail', 'appAccess', 'apps', 'compact'],
    coordinator: ['members', 'apps'],
    builder: ['check', 'apps'],
    worker: ['reads', 'updates', 'delegate', 'agents', 'mail', 'appAccess', 'apps', 'compact'],
    assistantChild: ['reads', 'mail', 'compact'],
  }

  for (const grant of GRANTS) {
    it(`${grant}: held by ${ALL.filter(([l]) => HELD[l as keyof typeof SEATS].includes(grant)).map(([l]) => l).join(', ') || 'no seat'}, and not by the rest`, () => {
      for (const [label, seat] of ALL) expect(has(seat, grant), label).toBe(HELD[label as keyof typeof SEATS].includes(grant))
    })
  }

  it('no seat, and the person, hold no grant', () => {
    for (const grant of GRANTS) {
      expect(has(null, grant), grant).toBe(false)
      expect(has('human', grant), grant).toBe(false)
    }
  })
})

describe("the Assistant's child: a worker less the grants it is withheld (#2577)", () => {
  it('each withheld grant is a worker\'s and not the child\'s; each grant it keeps is both\'s', () => {
    for (const grant of GRANTS.filter((g) => has(SEATS.worker, g))) {
      const withheld = (CHILD_WITHHOLDS as readonly Grant[]).includes(grant)
      expect(has(SEATS.assistantChild, grant), grant).toBe(!withheld)
    }
  })

  it("its tools are the worker's less the withheld grants' tools", () => {
    const worker = toolDefsFor(SEATS.worker, 'resident').map((t) => t.name)
    const child = toolDefsFor(SEATS.assistantChild, 'resident').map((t) => t.name)
    expect(child).toEqual(['read_session', 'recall', 'app_guide', 'mail', 'compact_self'])
    expect(worker).toEqual(expect.arrayContaining(child))
    expect(worker).toEqual(expect.arrayContaining(['update_centralu', 'ask_project', 'start_agent', 'agent_session', 'find_apps', 'attach_app', 'detach_app', 'app']))
  })

  it('is held to the worker ceiling less the ceilings of the sets it is withheld, and a seat without the modifier to its base', () => {
    const less = UPDATES_BUDGET_CHARS + DELEGATE_BUDGET_CHARS + AGENT_BUDGET_CHARS + APP_ACCESS_BUDGET_CHARS + APP_BUDGET_CHARS
    expect(residentBudget(SEATS.assistantChild)).toBe(RESIDENT_BUDGET_CHARS.worker - less)
    for (const [label, seat] of ALL.filter(([, s]) => !s.assistantChild)) expect(residentBudget(seat), label).toBe(RESIDENT_BUDGET_CHARS[seat.base])
  })
})

describe('commandsFor: the rare commands of a seat granted commands, in the commands tier only', () => {
  it('the Assistant has them in the commands tier and none in the resident tier', () => {
    expect(commandsFor(SEATS.assistant, 'commands')).toContain('usage_history')
    expect(commandsFor(SEATS.assistant, 'resident')).toEqual([])
  })

  it('a seat without the grant has none in either tier, nor does the person or no seat', () => {
    for (const tier of RARE_TIERS) {
      for (const [label, seat] of ALL.filter(([, s]) => !has(s, 'commands'))) expect(commandsFor(seat, tier), `${label} ${tier}`).toEqual([])
      expect(commandsFor('human', tier)).toEqual([])
      expect(commandsFor(null, tier)).toEqual([])
    }
  })
})
