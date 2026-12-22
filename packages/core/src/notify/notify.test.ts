import { describe, expect, it } from 'vitest'
import type { MailParty } from '@cc/protocol'
import { DEFAULT_NOTIFY_POLICY, mailNotification, readNotifyPolicy } from './notify.js'

describe('readNotifyPolicy: the policy a snapshot from another build holds (#384)', () => {
  it('an older snapshot without a later switch takes that switch on by default, not off', () => {
    const older = { approval: false, error: true, allDone: true, whenFocused: false, sound: false }
    expect(readNotifyPolicy(older)).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false, sound: false })
  })

  it('a newer snapshot keeps the switches this build knows and drops the rest', () => {
    const newer = { ...DEFAULT_NOTIFY_POLICY, error: false, quietHours: { from: 22, to: 7 } }
    expect(readNotifyPolicy(newer)).toEqual({ ...DEFAULT_NOTIFY_POLICY, error: false })
  })

  it('a broken value is no choice: each bad switch, or the whole policy, is the default', () => {
    expect(readNotifyPolicy({ done: 'yes', sound: false })).toEqual({ ...DEFAULT_NOTIFY_POLICY, sound: false })
    expect(readNotifyPolicy('loud')).toEqual(DEFAULT_NOTIFY_POLICY)
    expect(readNotifyPolicy([true])).toEqual(DEFAULT_NOTIFY_POLICY)
  })
})

const bg = { appFocused: false }

describe('mail to the person (#1630)', () => {
  const planner: MailParty = { address: 'session:s1', kind: 'session', sessionId: 's1', name: 'Planner', state: null }
  const centralu: MailParty = { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }
  it('every mail raises one, one that needs a reply too; the one switch and focus silence it (owner, 2026-12-22)', () => {
    expect(mailNotification({ from: planner, needsReply: false, preview: 'The build is green' }, bg)).toEqual({ title: 'Mail from Planner', body: 'The build is green' })
    expect(mailNotification({ from: centralu, needsReply: false, preview: 'Centralu refused mail' }, bg)).toMatchObject({ title: 'Mail from Centralu' })
    expect(mailNotification({ from: planner, needsReply: true, preview: 'Which branch?' }, bg)).toEqual({ title: 'Question from Planner', body: 'Which branch?' })
    expect(mailNotification({ from: planner, needsReply: true, preview: 'x' }, { ...bg, policy: { ...DEFAULT_NOTIFY_POLICY, approval: false } })).toBeNull()
    expect(mailNotification({ from: planner, needsReply: true, preview: 'x' }, { ...bg, policy: { ...DEFAULT_NOTIFY_POLICY, done: false, error: false } })).not.toBeNull()
    expect(mailNotification({ from: planner, needsReply: false, preview: 'x' }, { appFocused: true })).toBeNull()
    expect(mailNotification({ from: planner, needsReply: false, preview: 'x' }, { appFocused: true, policy: { ...DEFAULT_NOTIFY_POLICY, whenFocused: true } })).not.toBeNull()
  })
})
