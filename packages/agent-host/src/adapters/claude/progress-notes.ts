import { messageBlocks, str, type AssistantBody, type ReadBlock } from './json.js'

export class ProgressNotes {
  private readonly endedInThought = new Set<string>()

  nextThoughtIsNote(messageId: string | undefined): boolean {
    return messageId !== undefined && this.endedInThought.has(messageId)
  }

  read(message: AssistantBody | null | undefined): ReadBlock[] {
    const id = str(message?.id)
    let afterThought = this.endedInThought.delete(id)
    const blocks = messageBlocks(message).map((block): ReadBlock => {
      const note = afterThought
      afterThought = block.type === 'thinking'
      return note && block.type === 'thinking' ? { type: 'text', text: block.thinking } : block
    })
    if (id && blocks.length > 0 && afterThought) this.endedInThought.add(id)
    return blocks
  }
}
