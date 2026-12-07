import { asObj } from '../kernel/json-value.js'

/**
 * What a machine says of its "Allow auto from a linked computer" (#1273): the one reading of `host.hubAuto` (and of
 * `host.setHubAuto`, which answers the same) that the window (`LinkedMachine.hubAuto`) and the Assistant
 * (`LinkedSessions.hubAuto`) share. A failure (a timeout, a refusal there) is thrown as it came
 */
export type HubAuto = 'on' | 'off'

export async function askHubAuto(call: (method: string, params: unknown) => Promise<unknown>, allowed?: boolean): Promise<HubAuto> {
  const r = asObj(await (allowed === undefined ? call('host.hubAuto', {}) : call('host.setHubAuto', { allowed })))
  return r.allowed === true ? 'on' : 'off'
}
