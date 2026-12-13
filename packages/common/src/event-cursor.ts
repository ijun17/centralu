export type Greeting = { currentSeq: number; streamEpoch?: string | undefined; resyncRequired?: boolean | undefined }

export class EventCursor {
  private seq = 0
  private epoch: string | undefined
  private valid = false

  resumeFrom(): { afterSeq: number; streamEpoch?: string } | null {
    if (!this.valid) return null
    return { afterSeq: this.seq, ...(this.epoch ? { streamEpoch: this.epoch } : {}) }
  }

  greet(g: Greeting): { firstContact: boolean; newLifetime: boolean; resync: boolean } {
    const firstContact = !this.valid
    const sameLifetime = !firstContact && (g.streamEpoch === undefined || this.epoch === undefined || g.streamEpoch === this.epoch) && g.currentSeq >= this.seq
    const resync = firstContact || g.resyncRequired === true || !sameLifetime
    if (resync) this.seq = g.currentSeq
    this.epoch = g.streamEpoch
    this.valid = true
    return { firstContact, newLifetime: !sameLifetime, resync }
  }

  take(seq: number): boolean {
    if (seq <= this.seq) return false
    this.seq = seq
    return true
  }

  eventId(seq: number): string | undefined {
    return this.epoch === undefined ? undefined : `${this.epoch}:${seq}`
  }

  forget(): void {
    this.seq = 0
    this.epoch = undefined
    this.valid = false
  }
}
