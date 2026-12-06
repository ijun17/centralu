import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

/**
 * The person's card for a session using an app of a linked machine's project (#1938): it stands as an approval card in
 * the calling session and nothing is kept, so "always" is read as once and the next reach asks again.
 */
let w: CrossWorld
beforeEach(async () => {
  w = await crossWorld()
})
afterEach(async () => {
  await w.dispose()
})

const what = { text: 'export the sprites', machine: { name: 'Remote box', project: 'Sprites' } }

describe('the card for a linked machine project', () => {
  it('asks in the calling session naming the machine, and "always" passes this call only', async () => {
    const s = await w.callerSession()
    const first = w.mgr.consents.ensureProjectAccess(s, w.target.id, what)
    await w.until(() => !!w.card(s))
    const card = w.card(s)!
    expect(card.detail).toEqual({
      kind: 'project_access',
      from: { id: w.caller.id, name: w.caller.name },
      to: { id: w.target.id, name: 'Sprites', machine: 'Remote box' },
      text: 'export the sprites',
    })
    expect(w.mgr.listSessions().find((x) => x.id === s)?.state).toBe('waiting_approval')

    w.mgr.inputs.respondApproval(s, card.requestId, 'always')
    expect(await first).toEqual({ ok: true })

    const second = w.mgr.consents.ensureProjectAccess(s, w.target.id, what)
    await w.until(() => !!w.card(s))
    w.mgr.inputs.respondApproval(s, w.card(s)!.requestId, 'allow')
    expect(await second).toEqual({ ok: true })
  })

  it('a denial is refused in words the model can act on, and is not remembered', async () => {
    const s = await w.callerSession()
    // Asked from inside a turn, as a tool call asks (a card raised between turns closes back into its rest, #428)
    await w.mgr.inputs.send(s, 'reach the toolkit')
    const p = w.mgr.consents.ensureProjectAccess(s, w.target.id, what)
    await w.until(() => !!w.card(s))
    w.mgr.inputs.respondApproval(s, w.card(s)!.requestId, 'deny')
    const r = await p
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain(`did not allow ${w.caller.name} to reach Sprites on Remote box`)
    expect(!r.ok && r.error).toContain('Do not ask again')
    // The session goes back to work — it is still inside the tool call that asked
    expect(w.mgr.listSessions().find((x) => x.id === s)?.state).toBe('working')
  })

  it('a withdrawn question takes its card down and refuses', async () => {
    const s = await w.callerSession()
    const ac = new AbortController()
    const p = w.mgr.consents.ensureProjectAccess(s, w.target.id, what, ac.signal)
    await w.until(() => !!w.card(s))
    const requestId = w.card(s)!.requestId
    ac.abort()
    const r = await p
    expect(r.ok).toBe(false)
    expect(w.card(s)).toBeUndefined()
    expect(w.events.some((e) => e.type === 'approval_resolved' && e.requestId === requestId)).toBe(true)
  })

  it('needs no card inside its own project, and refuses another project of this computer without one', async () => {
    const s = await w.callerSession()
    expect(await w.mgr.consents.ensureProjectAccess(s, w.caller.id, what)).toEqual({ ok: true })
    const here = await w.mgr.consents.ensureProjectAccess(s, w.target.id, { text: 'export the sprites' })
    expect(here).toEqual({ ok: false, error: 'That project is no longer registered' })
    expect(w.card(s)).toBeUndefined()
  })
})
