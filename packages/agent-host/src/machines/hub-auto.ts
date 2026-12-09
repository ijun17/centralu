import { asObj } from '../kernel/json-value.js'

/**
 * What a machine says of its "Allow auto from a linked computer" (#1273): the one reading of `host.hubAuto` (and of
 * `host.setHubAuto`, which answers the same) that the window (`LinkedMachine.hubAuto`) and the Assistant
 * (`LinkedSessions.hubAuto`) share. A failure (a timeout, a refusal there) is thrown as it came
 */
export type HubAuto = 'on' | 'off'

/** A machine's answer to either call, as the setting it says */
const hubAutoSaid = (answer: unknown): HubAuto => (asObj(answer).allowed === true ? 'on' : 'off')

/** The read alone, for a call that only reads (`MirroredMachine.ask`, links/link-port.ts) */
export async function readHubAuto(read: (method: 'host.hubAuto', params: unknown) => Promise<unknown>): Promise<HubAuto> {
  return hubAutoSaid(await read('host.hubAuto', {}))
}

export async function askHubAuto(call: (method: string, params: unknown) => Promise<unknown>, allowed?: boolean): Promise<HubAuto> {
  return allowed === undefined ? readHubAuto(call) : hubAutoSaid(await call('host.setHubAuto', { allowed }))
}
