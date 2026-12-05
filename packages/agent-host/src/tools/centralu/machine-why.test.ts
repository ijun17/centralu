import { describe, expect, it } from 'vitest'
import type { MachineInfo } from '@cc/protocol'
import { machineWhy } from './machine-why.js'

/** Why a machine command failed, as an agent reads it: a next call is written in the one call shape (design §4⑥) */
describe('machineWhy', () => {
  it('names the update to run first as a call of the centralu tool, for the machine named', () => {
    const box = { name: 'Box' } as MachineInfo
    expect(machineWhy(box, { reason: 'no_switch' })).toBe(
      'Neither Centralu version this would switch between on "Box" can switch itself over, so nothing was switched. Instead: centralu(action="install_machine", args={machine: "Box", action: "update"}) to a newer version first.',
    )
    expect(machineWhy(null, { reason: 'no_switch' })).toContain('centralu(action="install_machine", args={machine: "…", action: "update"})')
  })
})
