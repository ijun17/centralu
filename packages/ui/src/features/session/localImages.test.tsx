import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MarkdownBlock } from './Markdown.jsx'
import { localImagePath } from './localImages.js'

describe('localImagePath', () => {
  it('takes absolute, home, relative, file URL and Windows paths as files', () => {
    expect(localImagePath('/Users/me/Desktop/run/grid.png')).toBe('/Users/me/Desktop/run/grid.png')
    expect(localImagePath('~/shots/a.png')).toBe('~/shots/a.png')
    expect(localImagePath('./out/a.png')).toBe('./out/a.png')
    expect(localImagePath('out/a.png')).toBe('out/a.png')
    expect(localImagePath('file:///tmp/a.png')).toBe('file:///tmp/a.png')
    expect(localImagePath('C:\\shots\\a.png')).toBe('C:\\shots\\a.png')
  })

  it('decodes what Markdown percent-encoded, so the host is asked for the path the reply wrote', () => {
    expect(localImagePath('/tmp/%ED%95%9C%EA%B8%80.png')).toBe('/tmp/한글.png')
    expect(localImagePath('/tmp/a%20b.png')).toBe('/tmp/a b.png')
    expect(localImagePath('/tmp/100%.png')).toBe('/tmp/100%.png')
  })

  it('leaves web addresses and every other scheme alone', () => {
    for (const src of ['https://example.com/a.png', 'http://x/a.png', '//cdn.example.com/a.png', 'data:image/png;base64,AA', 'javascript:alert(1)', 'mailto:a@b', '']) {
      expect(localImagePath(src), src).toBeNull()
    }
  })
})

describe('an image in a reply', () => {
  const render = (text: string, sessionId: string | null = 's1') =>
    renderToStaticMarkup(<MarkdownBlock text={text} projectRoot="/p" projectId="p1" sessionId={sessionId} />)

  it('never puts a file path in an img src: the host is asked for it instead', () => {
    const html = render('![Origin comparison](/Users/me/Desktop/run/.test/r1/origin-character-quality-grid.png)')
    expect(html).not.toContain('<img')
    expect(html).toContain('data-testid="image-waiting"')
    expect(html).toContain('data-path="/Users/me/Desktop/run/.test/r1/origin-character-quality-grid.png"')
  })

  it('keeps a file URL and an encoded path as the reply wrote them', () => {
    expect(render('![a](file:///tmp/a.png)')).toContain('data-path="file:///tmp/a.png"')
    expect(render('![a](</tmp/my shots/a.png>)')).toContain('data-path="/tmp/my shots/a.png"')
  })

  it('asks for a Windows path as the reply wrote it: backslashes, a drive, a file URL with a drive', () => {
    expect(render('![a](C:\\Users\\me\\shots\\a.png)')).toContain('data-path="C:\\Users\\me\\shots\\a.png"')
    expect(render('![a](C:/Users/me/shots/a.png)')).toContain('data-path="C:/Users/me/shots/a.png"')
    expect(render('![a](file:///C:/Users/me/a.png)')).toContain('data-path="file:///C:/Users/me/a.png"')
  })

  it('leaves a web image an ordinary img, as before', () => {
    expect(render('![logo](https://example.com/logo.png)')).toContain('<img src="https://example.com/logo.png" alt="logo"/>')
  })

  it('draws only the alt text for any other scheme', () => {
    const html = render('![x](javascript:alert(1)) ![y](data:image/png;base64,AAAA)')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('javascript')
    expect(html).toContain('x')
  })

  it('does not ask for a local image outside a reply, and says what it was', () => {
    const html = render('![shot](/tmp/a.png)', null)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('image-waiting')
    expect(html).toContain('shot')
  })
})
