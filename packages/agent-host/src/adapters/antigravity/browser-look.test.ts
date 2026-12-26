import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { eventually } from '../../../../../tooling/test-timing.js'
import { browserFolder } from './agent-files.js'
import { HOST_TEST_PLATFORM, runBrowser, tempData } from './agent-files.test-helpers.js'

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  watch: () => Object.assign(new EventEmitter(), { close: () => {} }),
}))

it('reads every address the helper is handed, also when the system reports no change of its folder (#3226)', async () => {
  const t = tempData()
  const folder = await browserFolder(t.home, HOST_TEST_PLATFORM)
  try {
    const found: string[] = []
    folder.watch((text) => found.push(text))
    for (const address of ['https://example.com/first', 'https://example.com/second']) {
      await runBrowser(folder.browser, address)
      await eventually(() => found.includes(address))
    }
    expect(found).toHaveLength(2)
  } finally {
    await folder.remove()
    t.done()
  }
})
