import { describe, expect, it } from 'vitest'
import { updateItself } from './self-update.js'

const LAUNCH = { command: 'cli', args: ['update'] }

function updated(o: { from: string | null; to: string | null; code?: number | null; out?: string; err?: string; failedAnyway?: RegExp }) {
  let now = o.from
  return updateItself({
    launch: LAUNCH,
    version: async () => now,
    run: async (launch) => {
      expect(launch).toEqual(LAUNCH)
      now = o.to
      return { code: o.code === undefined ? 0 : o.code, out: o.out ?? '', err: o.err ?? '' }
    },
    ...(o.failedAnyway ? { failedAnyway: o.failedAnyway } : {}),
  })
}

describe('whether a CLI updated itself (#2985; outputs as measured)', () => {
  it('did when its version changed, whatever its exit code says', async () => {
    expect(await updated({ from: '2.1.350', to: '2.1.355' })).toBeNull()
    expect(await updated({ from: '2.1.350', to: '2.1.355', code: 1, err: 'Error: later step' })).toBeNull()
  })

  it('had nothing to do when it ended well on the same version', async () => {
    expect(await updated({ from: '2.1.355', to: '2.1.355', out: 'Claude Code is up to date (2.1.355)\n' })).toBeNull()
    expect(await updated({ from: null, to: null })).toBeNull()
  })

  it('did not when it says so, with the words of its error output', async () => {
    const err = "Error: Failed to install native update\nError: EACCES: permission denied, open '/x/2.1.355'\n"
    expect(await updated({ from: '2.1.350', to: '2.1.350', code: 1, out: 'Checking for updates\n', err })).toBe("Failed to install native update EACCES: permission denied, open '/x/2.1.355'")
    expect(await updated({ from: '1', to: '1', code: 1, err: 'x'.repeat(900) })).toBe(`${'x'.repeat(300)}…`)
    expect(await updated({ from: '1', to: '1', code: 7 })).toBe('its update ended with exit code 7')
    expect(await updated({ from: '1', to: '1', code: null })).toBe('its update ended, and Centralu could not see how')
  })

  it('leaves npm’s warnings and a banner drawn with blocks out of the reason', async () => {
    const err = '  █▀▀█ █▀▀█\n  ▀▀▀▀ █▀▀▀\nnpm warn cleanup Failed to remove some directories [\nnpm error code EBUSY\nnpm error syscall rename\n'
    expect(await updated({ from: '1', to: '1', code: 1, err })).toBe('npm error code EBUSY npm error syscall rename')
  })

  it('did not when it ended well but printed its failure sentence', async () => {
    const out = '\u001b[90m│\u001b[39m\n\u001b[31m■\u001b[39m  Upgrade failed for npm (exit code 243).\n└  Done\n'
    expect(await updated({ from: '1.19.4', to: '1.19.4', out, failedAnyway: /Upgrade failed.*/ })).toBe('Upgrade failed for npm (exit code 243).')
    expect(await updated({ from: '1', to: '1', out: `Upgrade failed ${'x'.repeat(5000)}`, failedAnyway: /Upgrade failed.*/ })).toHaveLength(301)
  })

  it('did not when its version cannot be read afterwards', async () => {
    expect(await updated({ from: '1.19.4', to: null, out: '└  Done\n' })).toBe('Done')
  })
})
