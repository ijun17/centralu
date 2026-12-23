import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import * as kit from '../miniapps/runtime/test-helpers.js'
import { attachWorld } from '../miniapps/reach/session-miniapps.test-helpers.js'

describe('attachWorld dispose', () => {
  let holder: ChildProcess | undefined
  afterEach(() => {
    holder?.kill()
    holder = undefined
  })

  it.runIf(process.platform === 'win32')("removes the world's folder even when a process of the app is still working in it for a moment", async () => {
    const w = attachWorld(kit)
    const appFolder = w.plant('p1', 'notes')
    holder = spawn(process.execPath, ['-e', "console.log('ready'); setTimeout(() => {}, 1000)"], { cwd: appFolder, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    await new Promise<void>((resolve, reject) => {
      holder!.once('error', reject)
      holder!.stdout!.once('data', () => resolve())
    })

    await w.dispose()

    expect(existsSync(w.root)).toBe(false)
    expect(existsSync(w.roots.p1)).toBe(false)
  })
})
