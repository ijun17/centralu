import { describe, expect, it } from 'vitest'
import { agyUsageSnapshot } from './usage.js'

const answer = (groups: unknown) => JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } } })
const GROUPS = [
  { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.2549999952316284, reset_time: '2027-01-03T03:04:00Z' }] },
  {
    name: 'Gemini Models',
    description: 'Models within this group: Gemini',
    buckets: [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.800000011920929, reset_time: '2027-01-02T03:04:00Z' },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
    ],
  },
]

describe('what agy usage --json answered (1.6.5)', () => {
  it("is a window per limit, Gemini's first and its week the one shown", () => {
    expect(agyUsageSnapshot(answer(GROUPS))).toEqual({
      plan: null,
      daily: [],
      windows: [
        { id: 'gemini-models:weekly', label: 'Weekly', percent: 20, resetsAt: '2027-01-02T03:04:00Z', scope: 'Gemini Models', primary: true },
        { id: 'gemini-models:five-hour', label: 'Five Hour', percent: 0, resetsAt: null, scope: 'Gemini Models' },
        { id: 'claude-and-gpt-models:weekly', label: 'Weekly', percent: 74.5, resetsAt: '2027-01-03T03:04:00Z', scope: 'Claude and GPT models' },
      ],
    })
  })

  it('has the same names and ids when the agent leaves out "Remaining"', () => {
    const short = GROUPS.map((g) => ({ ...g, buckets: g.buckets.map((b) => ({ ...b, name: b.name.replace(' Remaining', '') })) }))
    expect(agyUsageSnapshot(answer(short))).toEqual(agyUsageSnapshot(answer(GROUPS)))
  })

  it('is refused in any other form, never read as no use', () => {
    for (const other of ['', 'Gemini Models\tWeekly Limit\t80%', '{}', answer('none'), answer([{ name: 'Gemini Models', buckets: [{ name: 'Weekly Limit' }] }])]) {
      expect(() => agyUsageSnapshot(other), other).toThrow("Antigravity's usage answer has a form Centralu does not read")
    }
  })
})
