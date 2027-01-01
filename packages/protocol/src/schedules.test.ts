import { describe, expect, it } from 'vitest'
import { RpcMethods } from './index.js'

const list = (schedule: Record<string, unknown>) => RpcMethods['schedules.list'].result.parse({ schedules: [schedule] }).schedules[0]
const least = { id: 's_1', text: 'Look at the new issues', to: { kind: 'new', projectId: 'p1' }, by: { kind: 'person' }, every: '0 9 * * 1-5', words: 'Weekdays at 09:00', zone: 'Asia/Seoul' }

describe('the list of schedules (#3607)', () => {
  it('reads the least a host sends, and fills in the rest', () => {
    expect(list(least)).toEqual({
      ...least,
      to: { kind: 'new', sessionId: null, projectId: 'p1', name: null },
      by: { kind: 'person', sessionId: null, projectId: null, name: null },
      next: null,
      paused: false,
      runs: [],
      can: [],
      machine: null,
    })
  })

  it('keeps a row whose target, run or action a newer host added', () => {
    const newer = list({ ...least, to: { kind: 'miniapp', name: 'Board', miniapp: 'board' }, runs: [{ at: 1, result: 'called' }], can: ['run', 'copy'] })
    expect(newer).toMatchObject({ to: { kind: 'miniapp', name: 'Board' }, runs: [{ at: 1, result: 'called', sessionId: null, mailId: null }], can: ['run', 'copy'] })
  })
})

describe('the calls that change a schedule (#3607)', () => {
  it('take what the form sends, and no empty text', () => {
    const save = RpcMethods['schedules.save'].params
    expect(save.safeParse({ text: 'Tidy up', projectId: 'p1', at: '2027-01-03 09:00' }).success).toBe(true)
    expect(save.safeParse({ id: 's_1', text: 'Tidy up', sessionId: 'a', every: '0 * * * *' }).success).toBe(true)
    expect(save.parse({ text: 'Board: Look', projectId: 'p1', appId: 'board', tool: 'look', every: '0 * * * *' })).toMatchObject({ appId: 'board', tool: 'look' })
    expect(save.safeParse({ text: '', projectId: 'p1', every: '0 * * * *' }).success).toBe(false)
    expect(RpcMethods['schedules.act'].params.safeParse({ id: 's_1', act: 'snooze' }).success).toBe(false)
  })
})
