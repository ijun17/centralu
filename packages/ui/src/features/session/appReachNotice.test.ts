import { describe, expect, it } from 'vitest'
import type { ExternalAppInfo } from '@cc/protocol/client'
import { droppedAppTitle } from './appReachNotice.js'

const app = (name: string, projectId: string): ExternalAppInfo => ({ appId: 'notes', projectId, name }) as ExternalAppInfo

describe('the app a link was dragged from (#2173)', () => {
  const apps = [app('Notes here', 'p1'), app('Notes there', 'm1.p1')]

  it('is the one in its own project, on this computer or a linked machine', () => {
    expect(droppedAppTitle(apps, { appId: 'notes', projectId: 'p1' })).toBe('Notes here')
    expect(droppedAppTitle(apps, { appId: 'notes', projectId: 'm1.p1' })).toBe('Notes there')
  })

  it('falls back to the id when the list has no such app', () => {
    expect(droppedAppTitle([app('Notes here', 'p1')], { appId: 'notes', projectId: 'm1.p1' })).toBe('notes')
  })
})
