import { describe, expect, it } from 'vitest'
import { INSIDE_CASES } from '../packages/agent-host/src/os/inside-cases.test-helpers.js'
import { relativeInside } from '../scripts/relative-inside.mjs'

describe("the build scripts' own answer to what is inside a folder", () => {
  const here = process.platform === 'win32' ? 'windows' : 'posix'
  it.each(INSIDE_CASES.filter((c) => c.family === here))('$path in $root is $rel, as os/rules.ts has it', ({ root, path, rel }) => {
    expect(relativeInside(root, path)).toBe(rel)
  })
})
