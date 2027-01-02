import { describe, expect, it } from 'vitest'
import { agentDepthOf, DEFAULT_UI_PREFERENCES, parseUiPreferences } from './entities.js'
import { PageFileName, looksOf, looksShown, readPage, withoutLook } from './theme.js'

const file = (name: string, text: string) => ({ name, path: `/pages/${name}.html`, text })

describe('the file of a page or a theme (#3653)', () => {
  it('gives its title, the side a theme is for, and each style with the line it begins on', () => {
    const text = '<!doctype html>\n<html><head>\n<title> Evening </title>\n<meta content="light" name="color-scheme">\n<style>\np {}\n</style></head>\n<body><style media="all">b {}</style></body></html>'
    expect(readPage(text)).toEqual({ title: 'Evening', base: 'light', styles: [{ text: '\np {}\n', line: 5 }, { text: '@media all {b {}}', line: 8 }], templates: [], leftOut: [] })
    expect(readPage('<meta name="color-scheme" content="only light">').base).toBe('light')
  })

  it('gives each template with the parts it is for and the line its content begins on', () => {
    const text = '<style media="(width > 400px)">a {}</style>\n<template for="project-rows > session-row[state=waiting]">\n<slot></slot><style>b {}</style></template>\n<template\n  for=\'top-bar\'\n>x</template><template>y</template>'
    expect(readPage(text)).toEqual({
      title: null,
      base: null,
      styles: [{ text: '@media (width > 400px) {a {}}', line: 1 }],
      templates: [{ for: 'project-rows > session-row[state=waiting]', text: '\n<slot></slot><style>b {}</style>', line: 2 }, { for: 'top-bar', text: 'x', line: 6 }],
      leftOut: [{ text: 'template', line: 6 }],
    })
  })

  it('reads the largest file at once, whatever stands in it: every look in the folder is read on the one thread of the host', () => {
    for (const piece of ['<a ', '<style ', '<', 'a', '<path d="M1 2L3 4"/>\n', '<!--', '</style ', '<template for="', '<template \'"', '<template "\'"', '<template for=a>', 'a=', '<style a="']) for (const around of [['<', ''], ['<style ', '>']]) readPage(around.join(piece.repeat(Math.floor((256 * 1024) / piece.length))))
  })

  it('names what it leaves out with its line, looks into no script and no comment, and closes nothing early', () => {
    const text = '<div>\n<script>const a = "<b><style>p{}</style>"</script>\n</div><!-- <style>q {}</style> -->\n<session-list></session-list><style>i::after { content: "<b>" }</style>'
    expect(readPage(text)).toMatchObject({
      styles: [{ text: 'i::after { content: "<b>" }' }],
      leftOut: [{ text: 'div', line: 1 }, { text: 'script', line: 2 }, { text: 'session-list', line: 4 }],
    })
  })

  it('reads what a half-written file holds so far', () => {
    for (const text of ['', '<', '<sty', '<!-- a', '<title>']) expect(readPage(text)).toMatchObject({ base: null, styles: [] })
    expect(readPage('<style>p { color: red').styles).toEqual([{ text: 'p { color: red', line: 1 }])
  })

  it('a file with a color scheme stands among the themes, in place of one of ours of the same name, every other among the pages', () => {
    const looks = looksOf([file('dark', '<title>My dark</title><meta name="color-scheme" content="dark">'), file('Big names', '<style></style>')])
    expect(looks.themes.map((t) => [t.id, t.name, t.path])).toEqual([
      ['light', 'Light', null],
      ['hc-dark', 'High contrast dark', null],
      ['hc-light', 'High contrast light', null],
      ['dark', 'My dark', '/pages/dark.html'],
    ])
    expect(looks.pages).toEqual([{ id: 'Big names', name: 'Big names', base: null, path: '/pages/Big names.html' }])
  })

  it('a name is a plain file name on every OS', () => {
    for (const name of ['Big names', 'evening-blue', '내 화면', 'v1.2']) expect(PageFileName.safeParse(name).success, name).toBe(true)
    for (const name of ['', '.removed', '../x', 'a/b', 'a\\b', 'a:b', 'a ', 'a.', 'a\u0000', 'x'.repeat(81)]) expect(PageFileName.safeParse(name).success, name).toBe(false)
  })

  it('what is shown is the theme of the side that is on and the page', () => {
    const prefs = { ...DEFAULT_UI_PREFERENCES, themeLight: 'paper' }
    expect(looksShown(prefs)).toEqual(['dark'])
    expect(looksShown({ ...prefs, themeMode: 'light', pages: ['Big names', 'Serif'] })).toEqual(['paper', 'Big names', 'Serif'])
    expect(withoutLook({ ...prefs, pages: ['Big names', 'paper', 'Serif'] }, 'paper')).toEqual({ themeLight: 'light', pages: ['Big names', 'Serif'] })
  })
})

describe('screen preferences, field by field', () => {
  it('lets only the sessions the person started start agents until they raise it: children each starting their own ran twelve sessions at once (#862)', () => {
    expect(agentDepthOf(parseUiPreferences({}))).toBe(1)
    expect(agentDepthOf({ agentDepth: 3 })).toBe(3)
  })

  it('one bad field falls back alone and keeps the others', () => {
    expect(
      parseUiPreferences({ sendWithModifierEnter: true, themeMode: 'sepia', accent: '#123456' }),
    ).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      sendWithModifierEnter: true,
      accent: '#123456',
    })
  })

  it('the agent models per tool and difficulty (#729) read as written; a malformed map falls back alone', () => {
    const agentModels = {
      codex: { heavy: { model: 'gpt-big', effort: 'high' } },
      claude: { light: { model: 'haiku' } },
    }
    expect(parseUiPreferences({ agentModels, sessionTools: false })).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      agentModels,
      sessionTools: false,
    })
    expect(
      parseUiPreferences({ agentModels: { codex: { heavy: { model: '' } } }, sessionTools: false }),
    ).toEqual({ ...DEFAULT_UI_PREFERENCES, sessionTools: false })
  })

  it('a blob from before themes reads with the theme defaults', () => {
    expect(parseUiPreferences({ sendWithModifierEnter: true })).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      sendWithModifierEnter: true,
    })
  })

  it('the text fields read tolerantly: a size lands on the nearest step, anything unusable is its default', () => {
    expect(
      parseUiPreferences({ textSize: 1.3, lineHeight: 'relaxed', bodyFont: 'Inter', codeFont: 'Menlo' }),
    ).toMatchObject({
      textSize: 1.25,
      lineHeight: 'relaxed',
      bodyFont: 'Inter',
      codeFont: 'Menlo',
    })
    expect(parseUiPreferences({ textSize: '1.1', lineHeight: 'airy', bodyFont: 3 })).toMatchObject({
      textSize: 1,
      lineHeight: 'normal',
      bodyFont: '',
    })
    expect(parseUiPreferences({ textSize: 0.9 }).textSize).toBe(0.925)
  })
})
