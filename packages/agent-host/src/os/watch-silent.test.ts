import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { eventually } from '../../../../tooling/test-timing.js'
import { realOs } from './real.js'

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  watch: () => Object.assign(new EventEmitter(), { close: () => {} }),
}))
vi.mock('../os.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../os.js')>()), losesWatchedChanges: () => true }))

it('a watched folder hears of a new file its system never reported (#3292)', async () => {
  const { env, files, paths } = realOs()
  const folder = files.mkdtempSync(paths.path.join(env.temp, 'cc-silent-'))
  files.utimesSync(folder, 1, 1)
  const heard: (string | null)[] = []
  const watcher = files.watch(folder, {}, (_event, name) => heard.push(name))
  try {
    files.writeFileSync(paths.path.join(folder, 'new.txt'), 'x')
    await eventually(() => heard.length > 0)
    expect(heard).toEqual([null])
  } finally {
    watcher.close()
    files.rmSync(folder, { recursive: true, force: true })
  }
})
