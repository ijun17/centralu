import { randomUUID } from 'node:crypto'
import { CONTINUE_WORDS } from '@cc/protocol'
import type { InputObserver } from './contract.js'

export type InputReceipt = { id: ReturnType<typeof randomUUID>; done: Promise<void>; cancelled: boolean; completed: boolean }

const CENTRALU_INPUT_MARK = 'ce47a1ce47a1'

export function centraluInputId(): ReturnType<typeof randomUUID> {
  const id = randomUUID()
  return `${id.slice(0, 8)}-${id.slice(9, 13)}-${id.slice(14, 18)}-${id.slice(19, 23)}-${CENTRALU_INPUT_MARK}`
}

export function isCentraluInputId(id: unknown): boolean {
  return typeof id === 'string' && id.length === 36 && id.toLowerCase().endsWith(`-${CENTRALU_INPUT_MARK}`)
}

export const UPDATE_NOTE_HEAD = '[Centralu] Notice: Centralu on this machine was updated'
export const UPDATE_CONTINUE_TEXT =
  `${UPDATE_NOTE_HEAD} while your turn was running, which stopped the turn before it finished. ` +
  CONTINUE_WORDS

const RETRY_NOTE_HEAD = "[Centralu] Notice: The model provider's servers were at capacity"
export const RETRY_NOTE =
  `${RETRY_NOTE_HEAD}, which ended your last turn. Nothing you did caused it. ` + CONTINUE_WORDS

const NETWORK_NOTE_HEAD = '[Centralu] Notice: The network dropped'
export const NETWORK_NOTE = `${NETWORK_NOTE_HEAD} during your last turn and ended it before it finished. It is back now. ${CONTINUE_WORDS}`
const LIMIT_NOTE_HEAD = "[Centralu] Notice: The account's usage limit"
export const LIMIT_NOTE = `${LIMIT_NOTE_HEAD} ended your last turn before it finished. The limit has reset. ${CONTINUE_WORDS}`

export function isCentraluNote(text: string): boolean {
  const t = text.trim()
  return [UPDATE_NOTE_HEAD, RETRY_NOTE_HEAD, NETWORK_NOTE_HEAD, LIMIT_NOTE_HEAD].some((head) => t.startsWith(head) || t.startsWith(head.replace('Notice: ', '')))
}

export class InputReceipts {
  private pending = new Map<string, { receipt: InputReceipt; resolve(): void; reject(e: Error): void; turn?: string; observer?: InputObserver; accepted?: true; read?: true }>()

  create(observer?: InputObserver, named?: ReturnType<typeof randomUUID>): InputReceipt {
    const id = named ?? centraluInputId()
    let resolve!: () => void
    let reject!: (e: Error) => void
    const done = new Promise<void>((yes, no) => { resolve = yes; reject = no })
    done.catch(() => {})
    const receipt = { id, done, cancelled: false, completed: false }
    this.pending.set(id, { receipt, resolve, reject, observer })
    return receipt
  }

  get size(): number { return this.pending.size }
  get ids(): string[] { return [...this.pending.keys()] }
  untaken(except: readonly string[]): number {
    let n = 0
    for (const [id, p] of this.pending) if (!p.accepted && !except.includes(id)) n++
    return n
  }

  accept(id: string): void {
    const p = this.pending.get(id)
    if (!p || p.accepted) return
    p.accepted = true
    p.observer?.accepted?.()
  }

  read(id: string): void {
    const p = this.pending.get(id)
    if (!p || p.read) return
    p.read = true
    p.observer?.read?.()
  }

  bind(receipt: InputReceipt, turn: string): void {
    const p = this.pending.get(receipt.id)
    if (!p) return
    this.accept(receipt.id)
    p.turn = turn
  }

  endTurn(turn: string): void {
    for (const [id, p] of this.pending) if (p.turn === turn) this.finish(id)
  }

  complete(ids: readonly string[]): void {
    for (const id of ids) this.finish(id)
  }

  fail(ids: readonly string[], error: Error): void {
    for (const id of ids) {
      const p = this.pending.get(id)
      if (!p) continue
      this.pending.delete(id)
      p.receipt.cancelled = true
      p.observer?.fail(error)
      p.reject(error)
    }
  }

  failAll(error: Error, processEnded = false): string[] {
    if (!processEnded) for (const [id, p] of this.pending) if (p.read) this.accept(id)
    const turns = [...new Set([...this.pending.values()].flatMap((p) => p.turn ? [p.turn] : []))]
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const p of pending) { p.receipt.cancelled = true; p.observer?.fail(error); p.reject(error) }
    return turns
  }

  private finish(id: string): void {
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    if (!p.accepted) p.observer?.accepted?.()
    p.receipt.completed = true
    p.observer?.complete()
    p.resolve()
  }
}
