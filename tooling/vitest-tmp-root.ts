import { mkdtempSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildLauncherEarly } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { removeTree, removeWithin } from './remove-tree.js'

export default async function setup(): Promise<() => Promise<void>> {
  const base = process.platform === 'darwin' ? '/tmp' : tmpdir()
  const old = Date.now() - 24 * 3600_000
  const names = await readdir(base).catch(() => [])
  await Promise.all(
    names
      .filter((n) => /^cr-[A-Za-z0-9]{6}$/.test(n))
      .map(async (n) => {
        const path = join(base, n)
        const made = (await stat(path).catch(() => null))?.mtimeMs
        if (made !== undefined && made < old) await removeWithin(path, 3000).catch(() => {})
      }),
  )
  const root = mkdtempSync(join(base, 'cr-'))
  process.env.CC_TEST_RUN_TMP = root
  buildLauncherEarly()
  return () => removeTree(root)
}
