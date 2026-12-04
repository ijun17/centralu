import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// #1948: start_agent, ask_project and a fork each gave work by a copy of their own; one way now, at its owner
describe('work is given one way', () => {
  it('no source but the flow itself registers a delegated turn: every giver goes through delegate', () => {
    const src = fileURLToPath(new URL('..', import.meta.url))
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/\.test(-helpers)?\.ts$/.test(f))
    const callers = files.filter((f) => readFileSync(join(src, f), 'utf8').includes('.startDelegation('))
    expect(callers.map((f) => f.replaceAll('\\', '/'))).toEqual(['sessions/delegation-flow.ts'])
  })
})
