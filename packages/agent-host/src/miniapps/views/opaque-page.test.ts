import { describe, expect, it } from 'vitest'
import { OPAQUE_PAGE_SANDBOX, opaquePage } from './opaque-page.js'

function configOf(body: string): unknown {
  const json = /<script type="application\/json" id="cc-view-config">([\s\S]*?)<\/script>/.exec(body)?.[1]
  return JSON.parse(json ?? 'null')
}

describe('an opaque page', () => {
  it('holds the document in a frame that may run scripts and nothing else, under a policy that reaches nowhere', () => {
    const page = opaquePage('<p>hi</p></body>', 'tauri://localhost', ['one()', 'two()'])
    expect(OPAQUE_PAGE_SANDBOX).toBe('allow-scripts')
    expect(page.csp).toContain("default-src 'none'")
    expect(page.csp).toContain("connect-src 'none'")
    expect(page.csp).toContain("frame-src 'none'")
    expect(configOf(page.body)).toEqual({
      mode: 'opaque',
      hostOrigin: 'tauri://localhost',
      sandbox: 'allow-scripts',
      allow: '',
      html: '<p>hi</p><script>one()</script><script>two()</script></body>',
    })
  })
})
