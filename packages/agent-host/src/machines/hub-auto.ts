import { asObj } from '../kernel/json-value.js'

export type HubAuto = 'on' | 'off'

const hubAutoSaid = (answer: unknown): HubAuto => (asObj(answer).allowed === true ? 'on' : 'off')

export async function readHubAuto(read: (method: 'host.hubAuto', params: unknown) => Promise<unknown>): Promise<HubAuto> {
  return hubAutoSaid(await read('host.hubAuto', {}))
}

export async function askHubAuto(call: (method: string, params: unknown) => Promise<unknown>, allowed?: boolean): Promise<HubAuto> {
  return allowed === undefined ? readHubAuto(call) : hubAutoSaid(await call('host.setHubAuto', { allowed }))
}
