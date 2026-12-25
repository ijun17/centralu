import { describe, expect, it } from 'vitest'
import { opaquePage } from './opaque-page.js'

function configOf(body: string): unknown {
  const json = /<script type="application\/json" id="cc-view-config">([\s\S]*?)<\/script>/.exec(body)?.[1]
  return JSON.parse(json ?? 'null')
}

describe('an opaque page', () => {
  const DOCUMENT = 'http://127.0.0.1:4100/key/document'

  it('frames that one document and nothing else, and the document may run scripts and reaches nowhere', () => {
    const page = opaquePage(DOCUMENT, 'tauri://localhost')
    expect(page.csp.split('; ')).toEqual(expect.arrayContaining(["default-src 'none'", `frame-src ${DOCUMENT}`]))
    expect(configOf(page.body)).toEqual({ mode: 'opaque', hostOrigin: 'tauri://localhost', sandbox: 'allow-scripts', allow: '', src: DOCUMENT })
    expect(page.documentCsp.split('; ')).toEqual(expect.arrayContaining(["default-src 'none'", "connect-src 'none'", "frame-src 'none'", 'sandbox allow-scripts']))
  })
})
