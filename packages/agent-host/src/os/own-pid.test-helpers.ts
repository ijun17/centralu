import { afterEach, beforeEach, vi, type MockInstance } from 'vitest'

const NO_PROCESS = -1

export function useOwnPidNoInventedRowHas(): void {
  let own: MockInstance<() => number>
  beforeEach(() => {
    own = vi.spyOn(process, 'pid', 'get').mockReturnValue(NO_PROCESS)
  })
  afterEach(() => own.mockRestore())
}
