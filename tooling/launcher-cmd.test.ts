import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureLauncher } from '../packaging/npm/centralu/bin/serve.mjs'

describe.skipIf(process.platform !== 'win32')('the Windows launcher in a folder named in Korean', () => {
  it('runs the CLI by its Korean path, on the console code page it had, and leaves that page set', () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-launcher-')))
    const profile = join(base, '사용자')
    const data = join(profile, '.centralu')
    const cli = join(profile, 'npm', 'centralu.mjs')
    mkdirSync(data, { recursive: true })
    mkdirSync(dirname(cli), { recursive: true })
    writeFileSync(
      cli,
      "import { execFileSync } from 'node:child_process'\n" +
        "const page = execFileSync(process.env.SystemRoot + '\\\\System32\\\\chcp.com').toString('latin1').trim()\n" +
        'console.log(JSON.stringify({ argv: process.argv.slice(2), page }))\n',
    )
    const file = ensureLauncher(data, { cliPath: cli }) as string
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const chcp = join(systemRoot, 'System32', 'chcp.com')

    const env = { PATH: '', SystemRoot: systemRoot }
    const codePage = () => /(\d+)\D*$/.exec(spawnSync(chcp, { env }).stdout.toString('latin1').trim())?.[1]
    const before = codePage()
    expect(before, 'chcp names the console code page').toMatch(/^\d+$/)
    let r
    try {
      r = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${chcp} 437 >nul & call "${file}" serve 한글 & ${chcp}"`], {
        windowsVerbatimArguments: true,
        env,
      })
    } finally {
      spawnSync(chcp, [before!], { env })
    }
    const lines = r.stdout.toString('latin1').split(/\r?\n/).filter(Boolean)
    expect(r.stderr.toString('utf8')).toBe('')
    expect(r.status).toBe(0)
    expect(lines).toHaveLength(2)
    const ran = JSON.parse(Buffer.from(lines[0]!, 'latin1').toString('utf8')) as { argv: string[]; page: string }
    expect(ran.argv).toEqual(['serve', '한글'])
    expect(ran.page).toMatch(/\b437\b/)
    expect(lines[1]).toMatch(/\b437\b/)
  })
})
