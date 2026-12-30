import { expect, it, vi } from 'vitest'
import { MailAcross, NOTHING_KEPT } from './mail.test-helpers.js'

it('many mail writes at once compare the receipts once, and a write after that compares them again', () => {
  const soon: (() => void)[] = []
  const across = new MailAcross({
    hostId: 'hub-0000000f',
    mailbox: {} as never,
    records: {} as never,
    reach: {} as never,
    settings: NOTHING_KEPT,
    signedOut: async () => null,
    soon: (fn) => void soon.push(fn),
  })
  const sync = vi.spyOn(across, 'sync').mockResolvedValue()
  across.linkUp({ selfName: () => 'Box' })
  for (let n = 1; n <= 2; n++) {
    for (let i = 0; i < 5; i++) across.changed()
    expect(soon).toHaveLength(1)
    soon.pop()?.()
    expect(sync).toHaveBeenCalledTimes(n)
  }
})
