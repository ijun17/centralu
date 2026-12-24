import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { installedConpty, lockedConpty } from '../packages/agent-host/scripts/locked-conpty.mjs'
import { CONPTY_FILES } from '../scripts/conpty-files.mjs'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

describe("the node-pty files a Windows host's terminals need", () => {
  it('are conpty.node, the DLL it loads and the OpenConsole.exe that starts', () => {
    expect(CONPTY_FILES).toEqual(['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'])
  })

  it.each(['packages/agent-host/scripts/bundle.mjs', 'scripts/release-npm.mts', 'scripts/host-package.mts'])('%s checks every one of them, from that list', (file) => {
    const text = code(read(file))
    expect(text).toMatch(/import \{ CONPTY_FILES[^}]*\} from '[./]*(?:\.\.\/)*(?:scripts\/)?conpty-files\.mjs'/)
    expect(text).not.toMatch(/['"`][^'"`]*conpty\.dll['"`]/)
  })
})

describe("the conpty.node that locks node-pty's list of consoles (#3036)", () => {
  const version = (name: string) => (createRequire(new URL('../packages/agent-host/package.json', import.meta.url))(`${name}/package.json`) as { version: string }).version

  it('stands in for the one of node-pty 1.1.0 only', () => {
    expect(
      [version('node-pty'), version('node-pty-locked')],
      'node-pty moved. Once a stable release has the lock (microsoft/node-pty#922), drop node-pty-locked and scripts/locked-conpty.mjs; until then, check that its conpty.node still fits.',
    ).toEqual(['1.1.0', '1.2.0-beta.19'])
  })

  it('is taken for Windows on x64 alone', () => {
    expect(['win32-arm64', 'linux-x64', 'darwin-arm64'].map(lockedConpty)).toEqual([null, null, null])
    expect(lockedConpty('win32-x64')).toMatch(/win32-x64[\\/]conpty\.node$/)
  })

  it.runIf(lockedConpty())('is the one this checkout runs; if not, run `pnpm -r rebuild`', () => {
    expect(readFileSync(installedConpty()).equals(readFileSync(lockedConpty() ?? ''))).toBe(true)
  })
})
