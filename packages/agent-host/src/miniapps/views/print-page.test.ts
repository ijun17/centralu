import { expect, it } from 'vitest'
import { printPage } from './print-page.js'

const DOCUMENT = 'http://127.0.0.1:4100/key/document'

it('a print page frames that one document, runs no script of its own, and lets the document show dialogs and nothing else more (#3201)', () => {
  const page = printPage(DOCUMENT, 'Costs')
  expect(page.csp.split('; ')).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'none'", `frame-src ${DOCUMENT}`, "base-uri 'none'"]))
  expect(page.body).toContain(`<iframe sandbox="allow-scripts allow-modals" src="${DOCUMENT}"></iframe>`)
  expect(page.documentCsp.split('; ')).toEqual(expect.arrayContaining(["default-src 'none'", "connect-src 'none'", "frame-src 'none'", 'sandbox allow-scripts allow-modals']))
})

it('a print page is titled as the report, since browsers name the saved file by it, and a title is never markup (#3201)', () => {
  expect(printPage(DOCUMENT, 'Q&A: a < b 하늘').body).toContain('<title>Q&amp;A: a &lt; b 하늘</title>')
  expect(printPage(DOCUMENT, '</title><script>x</script>').body).toContain('<title>&lt;/title>&lt;script>x&lt;/script></title>')
})
