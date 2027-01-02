import { isRecord, withoutLook } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { Emit } from './event-bus.js'
import { readStored, writeStored } from './stored.js'

const STORED = 'cc-mock-pages'

export class PagesMock {
  readonly files = new Map<string, string>()
  readonly answers: { requestId: string; says: string[] }[] = []

  constructor(
    private readonly emit: Emit,
    private readonly prefs: HostCalls['prefs'],
  ) {
    const stored = readStored(STORED)
    if (isRecord(stored)) for (const [name, text] of Object.entries(stored)) if (typeof text === 'string') this.files.set(name, text)
  }

  write(name: string, text: string | null): void {
    if (text === null) this.files.delete(name)
    else this.files.set(name, text)
    writeStored(STORED, Object.fromEntries(this.files))
    this.emit({ type: 'pages_changed' })
  }

  readonly pages: HostCalls['pages'] = {
    list: async () => ({
      folder: '/mock/data/pages',
      files: [...this.files].sort().map(([name, text]) => ({ name, text, path: `/mock/data/pages/${name}.html` })),
    }),
    remove: async ({ name }) => {
      const had = this.files.has(name)
      this.write(name, null)
      await this.prefs.set({ patch: withoutLook(await this.prefs.get(), name) })
      return { keptAt: had ? `/mock/data/pages/.removed/${name}.html` : null }
    },
    answer: async (said) => void this.answers.push(said),
  }
}
