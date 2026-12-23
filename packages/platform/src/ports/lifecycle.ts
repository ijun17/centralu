import type { RelaunchCheck } from '@cc/protocol/client'
import type { Unsubscribe } from './common.js'

export interface BackgroundPort {
  get(): Promise<boolean>
  set(on: boolean): Promise<boolean>
}

export type { RelaunchCheck }

export interface RelaunchPort {
  check(): Promise<RelaunchCheck>
  relaunch(): Promise<void>
  watchBusy(cb: (busy: boolean | null) => void): Unsubscribe
}
