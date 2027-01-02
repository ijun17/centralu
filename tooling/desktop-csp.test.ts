import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function csp(): Map<string, string[]> {
  const conf = JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json')) as { app: { security: { csp: string } } }
  return new Map(
    conf.app.security.csp
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name = '', ...values] = d.split(/\s+/)
        return [name, values] as [string, string[]]
      }),
  )
}

describe('desktop CSP', () => {
  it('opens only loopback http for frames — the port changes on every run and cannot be fixed', () => {
    expect(csp().get('frame-src')).toEqual(['http://127.0.0.1:*'])
  })

  it('lets a page of the person load no picture, font or style from elsewhere', () => {
    const d = csp()
    expect(d.get('img-src')).toEqual(["'self'", 'data:', 'blob:'])
    expect(d.get('style-src')).toEqual(["'self'", "'unsafe-inline'"])
    for (const name of ['font-src', 'media-src', 'style-src-elem']) expect(d.has(name), name).toBe(false)
  })

  it('has no child-src/default-src workaround that widens frames', () => {
    const d = csp()
    expect(d.get('default-src')).toEqual(["'self'"])
    expect(d.has('child-src')).toBe(false)
  })

  it('still loads scripts only from our own screen — plus the one first-paint script, by hash (#340)', () => {
    const [self, ...rest] = csp().get('script-src') ?? []
    expect(self).toBe("'self'")
    expect(rest).toHaveLength(1)
    expect(rest[0]).toMatch(/^'sha256-[A-Za-z0-9+/]+=*'$/)
  })
})
