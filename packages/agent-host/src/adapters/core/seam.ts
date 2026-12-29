import type { Attachment, NormalizedEvent } from '@cc/protocol'
import type { AgentProcess } from '../contract.js'
import type { InputReceipt } from '../input-receipts.js'
import type { ToolLaunch } from './tool-process.js'

type ProtocolErrorOf = Extract<NormalizedEvent, { type: 'error' }>['error']

export type TurnInput = {
  readonly id: string
  readonly text: string
  readonly compact: boolean
  readonly attachments?: readonly Attachment[]
}

export type TurnEnding =
  | { how: 'complete' }
  | { how: 'interrupted' }
  | { how: 'failed'; error: ProtocolErrorOf; inputError: Error | null; resetLater?: Promise<string | undefined> }

export interface RunningTurn {
  readonly stopAsked: boolean
  end(ending: TurnEnding, events?: () => readonly NormalizedEvent[]): void
}

export interface CoreIo {
  readonly process: AgentProcess
  emit(event: NormalizedEvent): void
  inputAccepted(inputId: string): void
  inputReturned(inputId: string): void
  externalId(id: string): void
  next(): void
}

export interface ToolWire {
  readonly label: string
  readonly install?: string
  readonly turns: {
    readonly interruptEndsProcess: boolean
    readonly interruptForInput?: boolean
  }
  readonly launch: ToolLaunch
  open(io: CoreIo, resume: { externalId: string } | null): Promise<{ externalId: string | null }>
  startTurn(input: TurnInput | null, turn: RunningTurn): void
  join?(input: TurnInput): void
  holds?(inputId: string): boolean
  takeBack?(): void
  readonly agentRuns?: string | null
  interrupt?(): void
  turnOver(why?: string): void
  questionOpen?(): boolean
  releaseCards(): void
  connectionEnded?(): void
  close(opts: { turnRunning: boolean }): Promise<void>
}

export type MidTurnInput = { readonly text: string; readonly receipt: InputReceipt | null; readonly name?: string }

export type ToolTurnEnding = { how: 'complete' | 'interrupted' } | { how: 'failed'; error: ProtocolErrorOf }

export interface MidTurnWire {
  readonly label: string
  open?(): Promise<void>
  hasConversation?(): boolean
  write?(inputs: readonly MidTurnInput[], queued: boolean): { answer: Promise<unknown>; blocking?: boolean }
  refusal?(err: Error): ProtocolErrorOf
  interrupt(toolTurnId: string, tracked: boolean): Promise<unknown>
  readonly stopConfirmMs?: number
  stopRefused?(): void
  turnOver?(): void
  idleStop?(tracked: boolean): void
  inFlight?(): boolean
  readonly exitWords?: string
  releaseCards(tracked: boolean): void
  connectionEnded(): void
  close?(): Promise<void>
}

