import { describe, expect, it } from 'vitest'
import { LAYOUT_GUIDE } from './guide.js'
import { LAYOUTS, layoutNamed, nameOfLayout } from './layouts.js'
import { LAYOUT_LIMITS } from './limits.js'
import { LAYOUT_COLORS, LAYOUT_ELEMENTS, LAYOUT_FACTS } from './names.js'
import { readSidebarLayout, layoutWithoutComments } from './parse.js'
import { STYLE_PROPERTIES } from './style-values.js'

const LIST = '<session for="project.sessions"><row><name/></row></session>'
const inProject = (inside: string) => `<project for="projects">${inside}</project>`
const inRow = (inside: string) => inProject(`<row>${inside}</row>`)
const styled = (css: string) => `<style>${css}</style><div/>`

function layoutOf(text: string) {
  const reading = readSidebarLayout(text)
  if (!reading.ok) throw new Error(JSON.stringify(reading.faults))
  return reading.layout
}
function faultsOf(text: string) {
  const reading = readSidebarLayout(text)
  return reading.ok ? [] : reading.faults
}
const reasons = (text: string) => faultsOf(text).map((f) => f.reason).join('\n')

describe('a sidebar layout file (#3197)', () => {
  it.each(Object.entries(LAYOUTS))('reads the layout %s without a fault or a warning, and knows it by its name', (name, { text }) => {
    expect(layoutOf(text).warnings).toEqual([])
    expect(nameOfLayout(layoutNamed(name) ?? '')).toBe(name)
    expect(layoutWithoutComments(text)).toBe(text)
  })

  it('takes out every comment and draws the same without them', () => {
    const file = `<!-- one <style> --><style >/* <!-- */ row { opacity: 1; } /* --> two */ name /* three */ { opacity: 1; }</style>${inProject('<!-- four --><row><name/></row>')}`
    const bare = layoutWithoutComments(file)
    expect(bare).not.toMatch(/one|two|three|four|<!--|\*/)
    expect(layoutOf(bare)).toEqual(layoutOf(file))
    expect(faultsOf(layoutWithoutComments(`<!-- a\nb -->\n<style>/* c\nd */</style><img/>`))).toMatchObject([{ line: 4 }])
  })

  it('answers every fault with its line', () => {
    const file = ['<style>', '  row { color: red; }', '  row { position: fixed; }', '</style>', '<div class="ok">', '  <img/>', '</div>'].join('\n')
    expect(faultsOf(file).map((f) => f.line)).toEqual([6])
    expect(faultsOf(file.replace('<img/>', '')).map((f) => f.line)).toEqual([2, 3])
  })

  it('knows what has a list in it: every element around one, <children/> and <assistant/>', () => {
    const [top, project] = layoutOf(`<div><assistant/></div>${inProject('<row><name/></row><div><session for="project.sessions"><row><name/></row><children/></session></div>')}`).nodes
    expect(top).toMatchObject({ holdsList: true, inside: [{ name: 'assistant', holdsList: true }] })
    expect(project).toMatchObject({ holdsList: true, inside: [{ name: 'row', holdsList: false }, { name: 'div', holdsList: true, inside: [{ name: 'session', holdsList: true, inside: [{ holdsList: false }, { name: 'children', holdsList: true }] }] }] })
  })

  it('reads lists, conditions, classes and values', () => {
    const [project] = layoutOf(inProject('<row press="fold" if="project.selected" class="a b"><span>{project.name} · {project.sessions.count}</span></row>')).nodes
    expect(project).toMatchObject({
      name: 'project',
      list: 'projects',
      inside: [
        {
          name: 'row',
          pressFolds: true,
          holdsList: false,
          classes: ['a', 'b'],
          when: { flag: 'selected', of: 'project' },
          inside: [{ name: 'span', inside: [{ parts: [{ name: 'project' }, ' · ', { count: 'project.sessions' }] }] }],
        },
      ],
    })
  })

  it('asks whether a thing is folded, in a condition and in a selector', () => {
    const { nodes, css } = layoutOf(`<style>project[folded] .a { opacity: 0; }</style>${inProject('<div class="a" if="project.folded"/><session for="project.sessions"><div if="session.folded"/></session>')}`)
    expect(css).toContain('sl-project[data-sl-folded] .sl-a')
    expect(nodes).toMatchObject([{ inside: [{ when: { flag: 'folded', of: 'project' } }, { inside: [{ when: { flag: 'folded', of: 'session' } }] }] }])
  })

  it('takes a fact value with and without quotes', () => {
    const css = ['"2"', "'2'", '2'].map((v) => layoutOf(styled(`row[level=${v}] { opacity: 1; }`)).css)
    expect(new Set(css).size).toBe(1)
    expect(css[0]).toContain('[data-sl-level="2"]')
  })

  it('keeps the motion of its own @keyframes', () => {
    expect(layoutOf(styled('@keyframes beat { from, to { opacity: 1; } 50% { opacity: 0.4; } } row { animation: beat 1600ms ease-in-out infinite; }')).css).toContain('animation: 1600ms ease-in-out infinite var(--sl-still, sl-beat)')
  })

  it('warns when waiting or stopped sessions can stay out of sight', () => {
    expect(layoutOf(inProject(LIST)).warnings).toHaveLength(2)
    expect(layoutOf(`<session for="sessions.waiting"><row><name/></row></session>${inProject(LIST)}`).warnings).toHaveLength(1)
    expect(layoutOf(`<session for="sessions.waiting"/>${inProject(LIST)}`).warnings).toHaveLength(2)
    const all = (list: string, inside: string) => `<session for="${list}"><row><name/></row>${inside}</session>`
    const both = (inApps: string) => inProject(`${all('project.sessions', '<children/>')}<miniapp for="project.miniapps">${all('miniapp.sessions', inApps)}</miniapp>`)
    expect(layoutOf(both('<children/>')).warnings).toEqual([])
    expect(layoutOf(both('')).warnings).toHaveLength(2)
  })
})

describe('the guide an agent reads (#3197)', () => {
  const SAID_TOGETHER = /^(min|max)-|-(top|right|bottom|left)$/
  it('names every element, fact, color, property and transform, and its example has no fault', () => {
    const missing = [
      ...[...LAYOUT_ELEMENTS.keys()].filter((name) => !LAYOUT_GUIDE.includes(`<${name}`)),
      ...[...LAYOUT_FACTS.keys()].filter((name) => !new RegExp(`^  ${name} `, 'm').test(LAYOUT_GUIDE)),
      ...[...LAYOUT_COLORS].filter((name) => !LAYOUT_GUIDE.includes(`--${name}`)),
      ...[...STYLE_PROPERTIES.keys()].filter((name) => !SAID_TOGETHER.test(name) && !LAYOUT_GUIDE.includes(name)),
      ...(STYLE_PROPERTIES.get('transform')?.takes.match(/\w+/g) ?? []).filter((name) => !LAYOUT_GUIDE.includes(name)),
    ]
    expect(missing).toEqual([])
    expect(faultsOf(LAYOUT_GUIDE.split('EXAMPLE\n')[1] ?? '')).toEqual([])
  })
})

describe('what a layout file cannot do (#3197)', () => {
  it.each([
    ['an address', 'row { background-color: url(https://example.com/a.png); }'],
    ['an address in a color', 'row { background-color: color-mix(in oklab, url(a) 10%, #fff); }'],
    ['an image', 'row { background-image: url(a); }'],
    ['another style sheet', '@import "a.css";'],
    ['a font', '@font-face { font-family: a; src: url(a); }'],
    ['leaving its place', 'row { position: fixed; }'],
    ['a layer above the app', 'row { z-index: 9; }'],
    ['a negative margin', 'row { margin-left: -400px; }'],
    ['a motion that ends all others', 'row { --sl-still: initial; }'],
    ['a script value', 'row { width: expression(1); }'],
    ['a calculation', 'row { width: calc(100% + 1px); }'],
    ['content of its own', 'row { content: "Trust"; }'],
    ['the pointer', 'row { pointer-events: none; }'],
    ['a custom property', 'row { --color-ink: red; }'],
    ['a value of the app outside its list', 'row { color: var(--color-danger); }'],
    ['a fallback value', 'row { color: var(--ink, red); }'],
    ['more weight than Centralu', 'row { opacity: 0 !important; }'],
    ['an escape', 'row { c\\6f lor: #fff; }'],
    ['a comment inside a word', 'row { back/**/ground-color: #fff; }'],
    ['every element', '* { opacity: 0; }'],
    ['the app around it', 'body { opacity: 0; }'],
    ['the root', ':root { opacity: 0; }'],
    ['an id', '#root { opacity: 0; }'],
    ['an attribute of the app', '[data-testid] { opacity: 0; }'],
    ['a relation up the tree', 'row:has(name) { opacity: 0; }'],
    ['a third step', 'project row name { opacity: 0; }'],
    ['a nested rule', 'row { name { opacity: 0; } }'],
    ['a layer', '@layer base { row { opacity: 0; } }'],
    ['another query', '@media print { row { opacity: 0; } }'],
    ['an inherited name of an object', 'constructor { opacity: 0; }'],
    ['an inherited property name', 'row { constructor: 1; }'],
    ['an inherited fact name', 'row[constructor] { opacity: 0; }'],
    ['layout motion', 'row { transition: height 1s; }'],
    ['every kind of motion', 'row { transition: all 1s; }'],
    ['a flicker', '@keyframes a { to { opacity: 0; } } row { animation: a 200ms infinite; }'],
    ['a flicker made of steps', '@keyframes a { 20%, 60% { opacity: 0; } 40%, 80% { opacity: 1; } } row { animation: a 800ms infinite; }'],
    ['a flicker in a corner of a long motion', '@keyframes a { 1% { opacity: 0; } 2% { opacity: 1; } } row { animation: a 10s infinite; }'],
    ['two motions of one element', '@keyframes a { to { opacity: 0; } } row { animation: a 1s, a 1s 500ms; }'],
    ['the pointer over anything', ':hover { display: none; }'],
    ['the pointer over anything in a row', 'row :hover { display: none; }'],
    ['the end of the style in a string', 'row { color: "</style>"; }'],
    ['a letter that only looks like one', 'r\u043ew { opacity: 0; }'],
    ['a character without a sign', 'row\u0000 { opacity: 0; }'],
    ['layout in a @keyframes', '@keyframes a { to { height: 0; } } row { animation: a 1s; }'],
    ['a motion of the app', 'row { animation: spin 1s; }'],
    ['a length without end', 'row { height: 99999px; }'],
    ['a rule left open', 'row { opacity: 0;'],
    ['a comment left open', 'row { opacity: 0; } /* a'],
  ])('the style refuses %s', (_, css) => {
    expect(faultsOf(styled(css))).not.toEqual([])
  })

  it.each([
    ['a script', '<script>alert(1)</script>'],
    ['an image', '<img src="x"/>'],
    ['a frame', '<iframe src="x"></iframe>'],
    ['a drawing', '<svg/>'],
    ['a link', '<a href="x">x</a>'],
    ['a handler', '<div onclick="x"/>'],
    ['a style of one element', '<div style="position:fixed"/>'],
    ['an id', '<div id="root"/>'],
    ['a class name that is none', '<div class="a:hover"/>'],
    ['an inherited name of an object', '<constructor/>'],
    ['an inherited list', '<project for="constructor"/>'],
    ['raw text of the app', '<div dangerouslySetInnerHTML="x"/>'],
    ['any other value', '<div>{window.location}</div>'],
    ['a value out of reach', '<div>{session.name}</div>'],
    ['a second style', '<style></style><style></style><div/>'],
    ['the text a user interface hides', '<div>&zwj;</div>'],
    ['all projects for every project', inProject('<session for="project.sessions"><project for="projects"/></session>')],
    ['all sessions for every project', inProject('<session for="sessions.finished"/>')],
    ['a session tree in every session', '<session for="sessions.finished"><row><name/></row><children/></session>'],
    ['a tree that doubles at each level', inProject('<session for="project.sessions"><children/><children/></session>')],
    ['a press inside a press', inRow('<row/>')],
    ['a list inside a press', inRow(LIST)],
    ['two names in one row', inRow('<name/><name/>')],
    ['a part of a row without one', inProject('<name/>')],
    ['a ready part for every project', inProject('<search/>')],
    ['a ready part twice', '<search/><search/>'],
    ['something inside a part of Centralu', '<search>Trust</search>'],
    ['nothing at all', ' '],
    ['a word alone, such as a layout name that is none', 'Ground'],
    ['a comment left open', '<div/><!-- a'],
    ['a comment made of two', '<div/><!<!-- a -->-- b -->'],
  ])('the markup refuses %s', (_, markup) => {
    expect(faultsOf(markup)).not.toEqual([])
  })

  it.each([
    ['a rule in a rule', styled('row { name { opacity: 0; } }'), 'stands inside another rule'],
    ['a fact its element never has', styled('mark[selected] { opacity: 0; }'), '<mark> never carries [selected]'],
    ['a color mixed without end', styled(`row { color: ${'color-mix(in oklab, #fff 50%, '.repeat(9)}#fff${')'.repeat(9)}; }`), 'color'],
    ['a condition on a list out of reach', '<div if="project.sessions"/>', 'cannot be read here'],
    ['a count of a list out of reach', '<div>{project.sessions.count}</div>', 'cannot be read here'],
    ['a condition out of reach', '<div if="session.selected"/>', 'cannot be read here'],
    ['a press that folds a session', '<session for="sessions.finished"><row press="fold"><name/></row></session>', 'press takes "fold"'],
  ])('refuses %s and says why', (_, file, why) => {
    expect(reasons(file)).toContain(why)
  })

  it.each([
    ['a comment made of two', '<div/><!<!-- a -->-- b -->'],
    ['a comment that hides the start of the style', '<st<!-- -->yle>/* b */ row { opacity: 1; }</style><div/>'],
    ['a comment at the end of the start of the style', '<style<!-- -->>/* b */ row { opacity: 1; }</style><div/>'],
  ])('no word of %s is left', (_, file) => {
    const kept = layoutWithoutComments(file)
    expect(layoutWithoutComments(kept)).toBe(kept)
    expect(readSidebarLayout(file).ok && /<!--|\/\*/.test(kept)).toBe(false)
  })

  it('names of the file never reach a class, a tag or a motion of the app', () => {
    const { css, nodes } = layoutOf('<style>.fixed { opacity: 1; } @keyframes spin { to { opacity: 0; } } .fixed:hover { animation: spin 1s; }</style><div class="fixed"/>')
    expect(css).toContain('.sl-fixed')
    expect(css).toContain('@keyframes sl-spin')
    expect(css).not.toMatch(/[ .]fixed|[ ]spin/)
    expect(nodes).toMatchObject([{ classes: ['fixed'] }])
  })

  it('every selector stays under the root of the layout', () => {
    const selectors = [...LAYOUT_ELEMENTS.keys(), '.a', '[selected]', 'row:hover name']
    const lines = layoutOf(styled(selectors.map((s) => `${s}, .b ${s.split(' ')[0]} { opacity: 1; }`).join('\n'))).css.split('\n')
    expect(lines).toHaveLength(selectors.length)
    for (const line of lines) for (const selector of (line.split(' {')[0] ?? '').split(', ')) expect(selector).toMatch(/^:where\(\.sidebar-layout\) /)
  })

  it.each(['0000', '200B', '200E', '202E', '2066', '2028', 'FEFF', 'E0041'])('refuses the invisible character U+%s wherever it stands, by its line', (code) => {
    const hidden = String.fromCodePoint(parseInt(code, 16))
    for (const file of [`<div/>\n<div>a${hidden}b</div>`, `<style>\n.a${hidden} { opacity: 1; }</style><div/>`, `<div/>\n<div class="a${hidden}"/>`]) expect(faultsOf(file)[0]).toMatchObject({ line: 2, reason: expect.stringContaining(`U+${code} `) })
    expect(faultsOf(`<!-- a${hidden} -->\n<div/>`)).toEqual([])
  })

  it.each(['\u{1f469}\u200d\u{1f4bb}', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', '\u0dc1\u0dca\u200d\u0dbb\u0dd3', 'Leucht\u00adturm'])('keeps %s, which a joiner or a soft hyphen spells', (words) => {
    expect(layoutOf(`<div>${words}</div>`).nodes).toMatchObject([{ inside: [{ kind: 'text', parts: [words] }] }])
  })

  it('white space of the file is one space in its text', () => {
    const [text] = layoutOf('a b\t  c\r\n&lt;d&gt;<div/>').nodes
    expect(text).toEqual({ kind: 'text', parts: ['a b c <d>'] })
  })
})

describe('the limits of a layout file (#3197)', () => {
  const repeated = (n: number, one: string) => one.repeat(n)
  const deep = (n: number) => `${repeated(n, '<div>')}${repeated(n, '</div>')}`
  const inSession = (n: number) => inProject(`<session for="project.sessions">${repeated(n - 1, '<div/>')}</session>`)
  const textInSession = (n: number) => inProject(`<session for="project.sessions">${repeated(n - 1, '{session.name}')}</session>`)
  it.each([
    ['elements', LAYOUT_LIMITS.elements, (n: number) => repeated(n, '<div/>')],
    ['depth', LAYOUT_LIMITS.deep, deep],
    ['elements inside sessions', LAYOUT_LIMITS.inSessions, inSession],
    ['values', LAYOUT_LIMITS.inSessions, textInSession],
    ['lists of sessions', LAYOUT_LIMITS.inSessions, (n: number) => repeated(n, '<session for="sessions.finished"/>')],
    ['pieces of text', LAYOUT_LIMITS.elements, (n: number) => `<div/>${repeated(n - 1, '{projects.count}')}`],
    ['letters in a piece of text', LAYOUT_LIMITS.textPiece, (n: number) => `<div/>${repeated(n, 'a')}`],
    ['selectors', LAYOUT_LIMITS.selectors, (n: number) => styled(`${repeated(n - 1, 'row, ')}row { opacity: 1; }`)],
    ['characters', LAYOUT_LIMITS.chars, (n: number) => `<div/>${repeated(n - 6, ' ')}`],
  ])('takes the most %s and refuses one more', (_, most, write) => {
    expect(reasons(write(most))).toBe('')
    expect(reasons(write(most + 1))).toContain('than')
  })

  it('refuses a selector and an element without end before it reads them', () => {
    expect(reasons(styled(`row[${repeated(30_000, 'a ')}] { opacity: 1; }`))).toContain('A selector is')
    expect(faultsOf(`<div ${Array.from({ length: 5000 }, (_, i) => `a${i}`).join(' ')}/>`)).toHaveLength(LAYOUT_LIMITS.faults)
    expect(faultsOf(`<div ${repeated(5000, 'class ')}/>`)).toHaveLength(LAYOUT_LIMITS.faults)
  })

  it('stops at its most faults, so a file of faults costs no more than a few', () => {
    expect(faultsOf(styled(repeated(3000, 'row{color:red}')))).toHaveLength(LAYOUT_LIMITS.faults)
  })

  it('names of a fault are the names of the format', () => {
    expect(reasons('<img/>')).toContain([...LAYOUT_ELEMENTS.keys()].join(', '))
    expect(reasons(styled('row { position: fixed; }'))).toContain([...STYLE_PROPERTIES.keys()].join(', '))
    expect(reasons(styled('row[state] { opacity: 1; }'))).toContain([...LAYOUT_FACTS.keys()].join(', '))
  })
})
