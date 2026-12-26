import type { MachineRecord, MachineRegistry } from './link-deps.js'

type Address = Pick<MachineRecord, 'sshTarget' | 'remote'>

export class AlreadyLinked extends Error {
  constructor(readonly first: Pick<MachineRecord, 'id' | 'name'>) {
    super(`Already linked as ${first.name}. Remove one of the two.`)
  }
}

export const nothingMoreLinked = (target: string, name: string): string => `${target} is already linked, as ${name}, so nothing more was linked.`

export function claimComputer(registry: MachineRegistry, id: string, mark: string): void {
  const first = registry.list().find((m) => m.mark === mark && m.id !== id)
  if (first) {
    registry.setMark?.(id, null)
    throw new AlreadyLinked(first)
  }
  registry.setMark?.(id, mark)
}

export function sameAddress(a: Address, b: Address): boolean {
  const place = ({ sshTarget, remote: r }: Address) => JSON.stringify([sshTarget, r.shell, r.shell === 'wsl' ? (r.wslDistro ?? '').toLowerCase() : '', r.command ?? '', r.dataDir ?? ''])
  return place(a) === place(b)
}
