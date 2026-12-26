import { withAttachmentPaths, type Attachment, type NormalizedEvent } from '@cc/protocol'
import { TurnStarts } from './turn-starts.js'
import type { CreateSessionOpts, EventSink, InputOrigin, InputReports, SessionHandle } from '../adapters/contract.js'
import { centraluInputId } from '../adapters/input-receipts.js'

type Given = { origin?: InputOrigin; words?: string; attachments?: readonly Attachment[]; ahead?: string; compact?: boolean; id?: string }
type Sends = Pick<SessionHandle, 'send' | 'dispose'>
export type Hosted<H> = Omit<H, 'send'> & { send(text: string, opts?: Given): void }

const processGone = (e: NormalizedEvent) => e.type === 'error' && (e.error.code === 'adapter_crashed' || e.error.code === 'conversation_locked')

export class InputHost {
  private readonly rows: (string | null)[] = []
  readonly starts: TurnStarts
  readonly inputs: InputReports
  private ends: (() => Promise<void>) | null = null

  constructor(
    private readonly sessionId: string,
    private readonly events: EventSink,
  ) {
    this.starts = new TurnStarts((_id, row) => this.rows[row - 1] ?? null, events)
    this.inputs = this.starts.reports(sessionId)
  }

  readonly emit: EventSink = (e) => {
    if (processGone(e)) {
      void this.ends?.()
      this.close()
    }
    this.events(e)
  }

  given(words: string | null, id: string = centraluInputId()): string {
    this.starts.given(this.sessionId, id, 'person', this.rows.push(words), false)
    return id
  }

  close(): void {
    this.starts.closed(this.sessionId)
  }

  handing<H extends Sends>(handle: H): Hosted<H> {
    const send = handle.send.bind(handle)
    const dispose = handle.dispose.bind(handle)
    this.ends = dispose
    return Object.assign(handle, {
      send: (text: string, { words, ...opts }: Given = {}) => {
        const own = words ?? (opts.origin?.kind === 'human' ? text : null)
        send(text, { ...opts, id: this.given(own === null ? null : withAttachmentPaths(own, opts.attachments), opts.id), ...(words === undefined ? {} : { byPerson: true as const }) })
      },
      dispose: async () => {
        await dispose()
        this.close()
      },
    })
  }
}

export async function hosted<H extends Sends>(create: (opts: CreateSessionOpts, emit: EventSink) => Promise<H>, opts: CreateSessionOpts, emit: EventSink): Promise<Hosted<H>> {
  const host = new InputHost(opts.sessionId, emit)
  return host.handing(await create({ ...opts, inputs: host.inputs }, host.emit))
}
