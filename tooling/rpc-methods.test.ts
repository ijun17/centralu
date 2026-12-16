import { describe, expect, it } from 'vitest'
import { METHOD_RIGHTS } from '../packages/agent-host/src/rpc.js'
import { declaredRpcMethods } from './rpc-methods.js'

describe('the RPC methods the guard pass knows', () => {
  it('names every declared RPC method, read from the declarations the host runs and not from a document', () => {
    expect([...declaredRpcMethods()].sort()).toEqual([...METHOD_RIGHTS.keys()].sort())
  })
})
