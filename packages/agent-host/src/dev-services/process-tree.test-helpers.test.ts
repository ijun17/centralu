import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, type TestContext } from 'vitest'
import { alive, cleanUp, settle, treePids } from './process-tree.test-helpers.js'

describe("treePids, the tree's pids by place in the tree", () => {
  it('puts the root first when the process below it wrote first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-treepids-'))
    try {
      const file = join(dir, 'pids')
      writeFileSync(file, '0 300\n2 100\n1 200\n')
      expect(treePids(file)).toEqual([100, 200, 300])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("cleanUp, the tree tests' cleanup", () => {
  let child: ChildProcess | undefined
  afterEach(async () => {
    child?.kill()
    if (child?.pid) await settle(() => alive(child!.pid!), (a) => !a, 10_000)
    child = undefined
  })
  const someoneElse = async (): Promise<number> => {
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
    const pid = child.pid!
    expect(await settle(() => alive(pid), Boolean, 10_000)).toBe(true)
    return pid
  }
  const after = (state: 'pass' | 'fail') => ({ task: { result: { state } } }) as unknown as TestContext

  it('leaves a live pid in its list alone after a test that passed', async () => {
    const pid = await someoneElse()
    await cleanUp([pid], after('pass'))
    expect(await settle(() => alive(pid), (a) => !a, 1_000)).toBe(true)
  })

  it('ends what a failed test left running and waits for it to be gone', async () => {
    const pid = await someoneElse()
    await cleanUp([pid], after('fail'))
    expect(alive(pid)).toBe(false)
  })
})
