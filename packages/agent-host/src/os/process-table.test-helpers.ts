import { afterAll, beforeAll } from 'vitest'
import { stopProcessTable, warmProcessTable } from './kill-tree.js'

export function useWarmProcessTable(): void {
  beforeAll(() => warmProcessTable())
  afterAll(() => stopProcessTable())
}
