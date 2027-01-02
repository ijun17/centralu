import { describe, expect, it } from 'vitest'
import { virtualFileLinter } from './eslint-virtual.test-helpers.js'

const eslint = virtualFileLinter()

async function lint(filePath: string, code: string) {
  const [res] = await eslint.lintText(code, { filePath, warnIgnored: false })
  return res?.messages ?? []
}
const ruleIds = (msgs: { ruleId?: string | null }[]) => msgs.map((m) => m.ruleId)

describe('ui layer boundary', () => {
  it('rejects importing a platform implementation', async () => {
    const msgs = await lint(
      'packages/ui/src/x.tsx',
      `import { createWebPlatform } from '@cc/platform/web'\nexport const a = createWebPlatform`,
    )
    expect(ruleIds(msgs)).toContain('no-restricted-imports')
  })

  it('rejects calling fetch directly', async () => {
    const msgs = await lint('packages/ui/src/x.tsx', `export const a = () => fetch('http://x')`)
    expect(msgs.length).toBeGreaterThan(0)
  })

  it('rejects constructing a WebSocket directly', async () => {
    const msgs = await lint('packages/ui/src/x.tsx', `export const a = () => new WebSocket('ws://x')`)
    expect(msgs.length).toBeGreaterThan(0)
  })

  it('a session state worked out in the UI or an app is an error; whether it is working is not (#2953)', async () => {
    for (const file of ['packages/ui/src/x.tsx', 'apps/desktop/src/x.tsx']) {
      expect(ruleIds(await lint(file, `export const a = (s: { state: string }) => s.state === 'error'`))).toEqual(['no-restricted-syntax'])
      expect(ruleIds(await lint(file, `export const a = (s?: { state: string }) => s?.state !== 'limited'`))).toEqual(['no-restricted-syntax'])
      expect(ruleIds(await lint(file, `export const a = (s: { state: string }) => 'error' === s.state`))).toEqual(['no-restricted-syntax'])
      expect(ruleIds(await lint(file, `export const a = (s?: { state: string }) => 'limited' !== s?.state`))).toEqual(['no-restricted-syntax'])
      expect(ruleIds(await lint(file, `export function a(s: { state: string }) { switch (s.state) { case 'idle': return 1; case 'working': return 2 } }`))).toEqual(['no-restricted-syntax'])
      expect(ruleIds(await lint(file, `export function a(s?: { state: string }) { switch (s?.state) { case 'error': return 1 } }`))).toEqual(['no-restricted-syntax'])
      expect(await lint(file, `export const a = (s: { state: string }) => s.state === 'working' || 'working' === s.state`)).toEqual([])
      expect(await lint(file, `export function a(s: { state: string }) { switch (s.state) { case 'working': return 1 } }`)).toEqual([])
    }
  })

  it('an animation held by a script is an error in the UI and in an app: WebKit keeps its element for good', async () => {
    for (const file of ['packages/ui/src/x.tsx', 'apps/web/src/x.tsx']) {
      expect(ruleIds(await lint(file, `export const a = (el: HTMLElement) => el.animate([], 200)`))).toEqual(['no-restricted-syntax'])
      expect(ruleIds(await lint(file, `export const a = (el?: HTMLElement) => el?.getAnimations().length`))).toEqual(['no-restricted-syntax'])
    }
  })

  it('rejects importing @tauri-apps', async () => {
    const msgs = await lint('packages/ui/src/x.tsx', `import { invoke } from '@tauri-apps/api/core'\nexport const a = invoke`)
    expect(ruleIds(msgs)).toContain('no-restricted-imports')
  })

  it('allows importing ports', async () => {
    const msgs = await lint(
      'packages/ui/src/x.tsx',
      `import type { Platform } from '@cc/platform/ports'\nexport type A = Platform`,
    )
    expect(msgs.filter((m) => m.severity === 2)).toEqual([])
  })
})

describe('core layer boundary', () => {
  it('rejects importing node IO', async () => {
    const msgs = await lint(
      'packages/core/src/x.ts',
      `import { readFileSync } from 'node:fs'\nexport const a = readFileSync`,
    )
    expect(ruleIds(msgs)).toContain('no-restricted-imports')
  })

  it('rejects importing react', async () => {
    const msgs = await lint('packages/core/src/x.ts', `import { useState } from 'react'\nexport const a = useState`)
    expect(ruleIds(msgs)).toContain('no-restricted-imports')
  })

  it('allows importing protocol', async () => {
    const msgs = await lint(
      'packages/core/src/x.ts',
      `import type { SessionState } from '@cc/protocol'\nexport type A = SessionState`,
    )
    expect(msgs.filter((m) => m.severity === 2)).toEqual([])
  })
})

describe('agent-host layer boundary', () => {
  it('rejects importing core (shares only protocol)', async () => {
    const msgs = await lint(
      'packages/agent-host/src/x.ts',
      `import { applyEvent } from '@cc/core'\nexport const a = applyEvent`,
    )
    expect(ruleIds(msgs)).toContain('no-restricted-imports')
  })
})

describe('common layer boundary', () => {
  it('rejects importing node IO and react, like core', async () => {
    const io = await lint('packages/common/src/x.ts', `import { readFileSync } from 'node:fs'\nexport const a = readFileSync`)
    expect(ruleIds(io)).toContain('no-restricted-imports')
    const react = await lint('packages/common/src/x.ts', `import { useState } from 'react'\nexport const a = useState`)
    expect(ruleIds(react)).toContain('no-restricted-imports')
  })
})

describe('layer table (boundaries/element-types)', () => {
  type Style = 'import' | 'export' | 'named-export' | 'dynamic'
  const refused = async (filePath: string, from: string, style: Style = 'import') => {
    const code = {
      import: `import { a } from '${from}'\nexport const b = a`,
      export: `export * from '${from}'`,
      'named-export': `export { a } from '${from}'`,
      dynamic: `export const b = () => import('${from}')`,
    }[style]
    return ruleIds(await lint(filePath, code)).includes('boundaries/element-types')
  }

  it.each([
    { file: 'packages/protocol/src/x.ts', allowed: ['zod', './other.js'], refused: ['@cc/core', '@cc/common', '../../core/src/index.js', '../../core/src', '../../core/src/session'] },
    { file: 'packages/common/src/x.ts', allowed: ['./other.js'], refused: ['@cc/core', '@cc/protocol'] },
    { file: 'packages/core/src/x.ts', allowed: ['@cc/common', '@cc/protocol'], refused: ['@cc/platform/ports', '@cc/ui'] },
    { file: 'packages/platform/src/ports/x.ts', allowed: ['@cc/protocol'], refused: ['@cc/common', '@cc/core'] },
    { file: 'packages/platform/src/web/x.ts', allowed: ['@cc/common', '@cc/platform/ports'], refused: ['@cc/core', '@cc/ui'] },
    { file: 'packages/ui/src/x.tsx', allowed: ['@cc/core', '@cc/platform/ports'], refused: ['@cc/platform/mock', '@cc/platform/tauri'] },
    { file: 'packages/ui/src/x.test.tsx', allowed: ['@cc/platform/mock', '@cc/core'], refused: ['@cc/platform/tauri'] },
    { file: 'packages/agent-host/src/adapters/x.ts', allowed: ['@cc/common', '../../miniapps/rules/contract.js'], refused: ['@cc/core', '@cc/ui'] },
    { file: 'packages/platform/src/x.ts', allowed: ['@cc/protocol', './ports/index.js'], refused: ['@cc/core', '@cc/ui', './web/index.js'] },
    { file: 'packages/platform/src/web/x.ts', allowed: ['../capabilities.js', '../engine.js'], refused: ['../../../ui/src/index.js'] },
    { file: 'apps/web/src/x.ts', allowed: ['@cc/platform/web', '@cc/ui'], refused: ['../../../packages/agent-host/src/index.js', '../../../packages/agent-host/src'] },
  ])('$file takes only what its row allows', async ({ file, allowed, refused: banned }) => {
    for (const from of banned) expect(await refused(file, from), `${file} importing ${from}`).toBe(true)
    for (const from of allowed) expect(await refused(file, from), `${file} importing ${from}`).toBe(false)
  })

  it('judges a re-export and a dynamic import as it judges an import', async () => {
    for (const style of ['export', 'named-export', 'dynamic'] as const) {
      expect(await refused('packages/protocol/src/x.ts', '@cc/core', style)).toBe(true)
      expect(await refused('packages/core/src/x.ts', '@cc/common', style)).toBe(false)
    }
  })

  it('reads a path below an alias as the alias folder, and refuses an @cc/ specifier that is none', async () => {
    expect(await refused('packages/agent-host/src/x.ts', '@cc/platform/mock/demo')).toBe(true)
    const msgs = await lint('packages/ui/src/x.tsx', "import { a } from '@cc/nowhere'\nexport const b = a")
    expect(msgs.map((m) => m.message).join()).toMatch(/not an alias/)
  })
})
