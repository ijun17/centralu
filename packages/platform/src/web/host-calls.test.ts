import { RpcMethods } from '@cc/protocol'
import { rpcMethodNames } from '@cc/protocol/client'
import { expect, it } from 'vitest'
import { hostCalls } from './host-calls.js'

function recorded(answer: unknown = {}) {
  const sent: [method: string, params: object][] = []
  const host = hostCalls(rpcMethodNames, {
    call: async (method, params) => {
      sent.push([method, params])
      return answer
    },
  })
  return { host, sent }
}

it('has a call for every method the protocol declares, sent under its own name with the params it was given', async () => {
  expect([...rpcMethodNames].sort()).toEqual(Object.keys(RpcMethods).sort())
  const { host, sent } = recorded()
  const groups = host as unknown as Record<string, Record<string, (params?: object) => Promise<unknown>>>
  for (const method of rpcMethodNames) {
    const [group, name] = method.split('.')
    await groups[group!]![name!]!({ of: method })
  }
  expect(sent).toEqual(rpcMethodNames.map((method) => [method, { of: method }]))
})

it("gives the host's answer back as it came, and an ask without params sends none", async () => {
  const answer = [{ id: 's1' }]
  const { host, sent } = recorded(answer)
  expect(await host.sessions.list()).toBe(answer)
  expect(sent).toEqual([['sessions.list', {}]])
})

it('names a linked machine in the frame, and leaves this computer out of it', async () => {
  const { host, sent } = recorded()
  for (const machine of ['box', null, undefined]) await host.agents.models({ tool: 'claude', machine })
  expect(sent.map(([, params]) => params)).toStrictEqual([{ tool: 'claude', machine: 'box' }, { tool: 'claude' }, { tool: 'claude' }])
})
