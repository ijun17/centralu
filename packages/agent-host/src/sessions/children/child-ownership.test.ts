import { beforeEach, describe, expect, it } from 'vitest'
import { ChildOwnership } from './child-ownership.js'

/*
 * The ownership state on its own (#428): an owner change moves every map in one call. The sessions module's tests
 * (handoff-children, busy-requests) cover the same state through the tools.
 */

let own: ChildOwnership

beforeEach(() => {
  own = new ChildOwnership()
})

describe('forgetting a session', () => {
  it('drops what a handoff gave from it or to it', () => {
    own.moveOwner('gone', 'heir', ['c1'])
    own.moveOwner('other', 'gone', ['c2'])
    own.moveOwner('x', 'y', ['gone'])
    own.moveOwner('other', 'heir', ['c3'])
    own.forgetHandedOver('gone')
    expect([...own.handedOver.keys()]).toEqual(['c3'])
  })
})

describe('a turn that ends', () => {
  it("says an update cut it, once (#1966)", () => {
    own.noteContinuedCut('s')
    expect(own.turnEnded('s')).toEqual({ cut: true })
    expect(own.turnEnded('s')).toEqual({})
  })
})
