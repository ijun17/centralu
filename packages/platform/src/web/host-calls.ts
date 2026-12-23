import type { HostCalls } from '../ports/index.js'

type Caller = { call(method: string, params: object): Promise<unknown> }

export function hostCalls(methods: readonly string[], rpc: Caller): HostCalls
export function hostCalls(methods: readonly string[], rpc: Caller): Record<string, Record<string, unknown>> {
  const groups: Record<string, Record<string, unknown>> = {}
  for (const method of methods) {
    const [group = '', name = ''] = method.split('.')
    const calls = (groups[group] ??= {})
    calls[name] = ({ machine, ...params }: { machine?: string | null } = {}) => rpc.call(method, machine ? { ...params, machine } : params)
  }
  return groups
}
