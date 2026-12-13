import type { Readable } from 'node:stream'
import { lineSplitter } from '../kernel/stream-text.js'

export { lineSplitter } from '../kernel/stream-text.js'

export async function* readLines(stream: Readable): AsyncGenerator<string> {
  const ready: string[] = []
  const split = lineSplitter((line) => ready.push(line))
  for await (const chunk of stream) {
    split.push(chunk as Buffer | string)
    while (ready.length > 0) yield ready.shift()!
  }
  split.flush()
  while (ready.length > 0) yield ready.shift()!
}
