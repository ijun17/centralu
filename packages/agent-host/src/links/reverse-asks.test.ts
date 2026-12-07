import { afterEach, describe, expect, it } from 'vitest'
import { LinkedHubs } from './linked-hubs.js'
import { reverseTable } from './reverse-link.test-helpers.js'
import { ReverseCallTable } from './reverse-calls.js'
import { runCleanups } from './links-world.test-helpers.js'

/**
 * The reverse direction (#550, docs/plans/remote-hub.md §12.7): a hub offers itself to a linked machine. Real hosts in one process, each with its own store, session manager, RPC handler
 * and server, wired as main.ts wires them; only the transport is loopback instead of ssh.
 */

afterEach(runCleanups)

describe('several hubs, and builds from before the reverse direction (#550)', () => {
  it("shows a hub under a label none of this host's own machines has, in mail", async () => {
    const hubs = new LinkedHubs({ call: async () => ({}), machines: () => ['studio'] })
    hubs.offer(7, { hub: { id: 'hub-00000001', name: 'Studio', label: 'studio' }, mail: true, you: 'm1' })
    expect(hubs.peer('hub-00000001')?.label).toBe('studio-2')
  })

  it('names what a machine may ask as mail and the apps registered it, in the words it always had', async () => {
    const unused = async (): Promise<never> => {
      throw new Error('not called')
    }
    const answer = reverseTable({
      across: { fromMachine: unused, rows: unused },
      apps: { calls: { list: unused, call: unused, cancel: () => {} }, notice: unused, approve: unused },
    })
    await expect(answer({ id: 'm1', name: 'Box' }, 'hub.other', {}, new AbortController().signal)).rejects.toThrow(
      'Unknown method: hub.other. A linked machine may ask this computer mail with hub.mail and hub.mailRows, and its apps with hub.apps, hub.appCall, hub.appCancel, hub.appNotice and hub.approveAppCall.',
    )
    await expect(reverseTable({})({ id: 'm1', name: 'Box' }, 'hub.mail', {}, new AbortController().signal)).rejects.toThrow(
      'Unknown method: hub.mail. A linked machine may ask this computer nothing.',
    )
  })

  it('refuses a call a second module registers, keeping the first answer', async () => {
    const table = new ReverseCallTable()
    table.onReverse('mail', { 'hub.mail': async () => 'first' })
    expect(() => table.onReverse('its apps', { 'hub.apps': async () => 'apps', 'hub.mail': async () => 'second' })).toThrow('Reverse calls registered twice: hub.mail')
    expect(await table.answer({ id: 'm1', name: 'Box' }, 'hub.mail', {}, new AbortController().signal)).toBe('first')
    await expect(table.answer({ id: 'm1', name: 'Box' }, 'hub.apps', {}, new AbortController().signal)).rejects.toThrow('A linked machine may ask this computer mail with hub.mail.')
  })

  // ask_project went (design §9): an older machine that still asks gets the unknown-method error (docs/protocol.md §3.2)
  it('answers hub.projects and hub.askProject as methods it does not have', async () => {
    const answer = reverseTable({})
    for (const method of ['hub.projects', 'hub.askProject']) {
      await expect(answer({ id: 'm1', name: 'Box' }, method, {}, new AbortController().signal)).rejects.toThrow(`Unknown method: ${method}.`)
    }
  })
})
