import { it, vi } from 'vitest'

const probe = process.env.CC_STALL_PROBE === '1'
const clock = process.hrtime.bigint.bind(process.hrtime)
const hold = (ms: number) => {
  const end = clock() + BigInt(ms) * 1_000_000n
  let now = clock()
  while (now < end) now = clock()
}

it.runIf(probe)('holds the loop', () => hold(3_000))

it.runIf(probe)('holds the loop with its timers faked', () => {
  vi.useFakeTimers()
  try {
    hold(3_000)
  } finally {
    vi.useRealTimers()
  }
})

it.runIf(probe)('gives the loop a turn between the steps', async () => {
  for (let i = 0; i < 6; i++) {
    hold(500)
    await new Promise((r) => setImmediate(r))
  }
})
