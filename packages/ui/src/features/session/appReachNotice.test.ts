import { describe, expect, it } from 'vitest'
import type { MiniappInfo } from '@cc/protocol/client'
import { droppedApp } from './appReachNotice.js'

const app = (name: string, projectId: string): MiniappInfo => ({ appId: 'notes', projectId, name }) as MiniappInfo

describe('the app a link was dragged from (#2173)', () => {
  const apps = [app('Notes here', 'p1'), app('Notes there', 'm1.p1')]

  it('is the one in its own project, on this computer or a linked machine', () => {
    expect(droppedApp(apps, { appId: 'notes', projectId: 'p1' }).title).toBe('Notes here')
    expect(droppedApp(apps, { appId: 'notes', projectId: 'm1.p1' }).title).toBe('Notes there')
  })

  it('says whether it is a mini app sessions of other projects may attach', () => {
    const root = { ...app('Board', 'p2'), root: true }
    expect([droppedApp([root], { appId: 'notes', projectId: 'p2' }).root, droppedApp(apps, { appId: 'notes', projectId: 'p1' }).root]).toEqual([true, false])
  })

  it('falls back to the id when the list has no such app', () => {
    expect(droppedApp([app('Notes here', 'p1')], { appId: 'notes', projectId: 'm1.p1' }).title).toBe('notes')
  })
})
