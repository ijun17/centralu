import { expect, it } from 'vitest'

it.runIf(process.env.CC_LISTED_PROBE === '1')('runs in the vitest a listed test started', () => {
  expect(1).toBe(1)
})
