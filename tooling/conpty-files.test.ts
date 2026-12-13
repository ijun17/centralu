import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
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
