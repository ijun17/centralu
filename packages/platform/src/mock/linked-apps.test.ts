import { describe, expect, it } from 'vitest'
import type { ExternalAppInfo } from '@cc/protocol/client'
import { createMockPlatform } from './index.js'

const row = (machine: string | null): ExternalAppInfo => ({
  appId: 'notes',
  projectId: null,
  name: machine ? 'Notes there' : 'Notes here',
  status: 'stopped',
  trusted: true,
  ...(machine ? { machine } : {}),
}) as ExternalAppInfo

describe('the mock finds a linked machine’s user-folder app by its machine', () => {
  it('restart, remove and setSecret reach the machine’s app, not this computer’s', async () => {
    const mock = createMockPlatform()
    try {
      mock.setExternalApps([row(null), row('m1')])
      await expect(mock.apps.restart('notes', null, 'm1')).resolves.toBeUndefined()
      await expect(mock.apps.setSecret('notes', null, 'TOKEN', 'x', 'm1')).rejects.toThrow(/does not declare/)
      await expect(mock.apps.restart('notes', null)).resolves.toBeUndefined()
      await expect(mock.apps.restart('notes', null, 'm2')).rejects.toThrow()
      await mock.apps.remove('notes', null, 'm1')
      expect(mock.removedApps).toEqual(['notes'])
      await expect(mock.apps.restart('notes', null, 'm1')).rejects.toThrow()
      await expect(mock.apps.restart('notes', null)).resolves.toBeUndefined()
    } finally {
      await mock.dispose()
    }
  })
})
