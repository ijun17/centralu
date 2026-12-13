import type { RelaunchCheck, RpcParams, UpdateStatus } from '@cc/protocol/client'
import type { Unsubscribe } from './common.js'

export interface UpdatePort {
  status(force?: boolean): Promise<UpdateStatus>
  setAuto(enabled: boolean): Promise<UpdateStatus>
  setAutoApply(enabled: boolean): Promise<UpdateStatus>
  apply(): Promise<UpdateStatus>
  answerApply(a: RpcParams<'updates.answerApply'>): Promise<{ ticket: string | null }>
  reportApply(r: { requestId: string; ticket: string; started?: boolean; error?: string }): Promise<void>
}

export interface DiagnosticsPort {
  reportCrash(r: { message: string; stack: string; componentStack: string; version?: string }): Promise<void>
  reportMemory(counts?: Record<string, number>): Promise<{ on: boolean }>
  listeners(): Record<string, number>
}

export interface ProcessPort {
  strays(): Promise<{ pid: number; command: string; cwd: string }[]>
  stop(pids: number[]): Promise<{ stopped: number }>
}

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
