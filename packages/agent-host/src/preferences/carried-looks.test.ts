import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { looksOf, readPage, THEME_TOKENS } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { startLooks, textPage, themePage } from './carried-looks.js'
import { PageFiles } from './pages.js'
import { UiPreferenceStore } from './ui-preferences.js'

const { files: disk, paths } = realOs()
const at = paths.path

let root: string
let store: Store
let pages: PageFiles
let prefs: UiPreferenceStore

const themes = () => at.join(root, 'themes')
const carry = () => startLooks(pages, prefs, themes())
const names = () => disk.readdirSync(at.join(root, 'pages')).sort()
const theme = (id: string, file: unknown) => disk.writeFileSync(at.join(themes(), `${id}.json`), typeof file === 'string' ? file : JSON.stringify(file))

beforeEach(() => {
  root = tempRoot('cc-carry-')
  disk.mkdirSync(themes())
  store = new Store()
  pages = new PageFiles(root, () => {})
  prefs = new UiPreferenceStore({ store, emit: () => {}, turnContinue: { settingsChanged: () => {} } })
})

afterEach(async () => {
  vi.restoreAllMocks()
  pages.close()
  store.close()
  await removeTree(root)
})

describe('what a person had before pages', () => {
  it('a theme file becomes a file of the same name, so the choice still finds it, and the old file stays', async () => {
    theme('evening-blue', { $schema: './theme.schema.json', name: 'Evening blue', base: 'dark', tokens: { 'surface-floor': '#101820', line: '#223' } })
    theme('theme.schema', {})
    prefs.setUiPreferences({ themeDark: 'evening-blue' })
    await carry()
    expect(names()).toEqual(['evening-blue.html'])
    const { files } = await pages.list()
    expect(looksOf(files).themes.find((t) => t.id === 'evening-blue')).toMatchObject({ name: 'Evening blue', base: 'dark' })
    expect(files[0]!.text).toContain('  --color-surface-floor: #101820;\n')
    expect(files[0]!.text).toContain('  --color-line-chrome: var(--color-line);\n')
    expect(prefs.uiPreferences()).toMatchObject({ themeDark: 'evening-blue', pages: [] })
    expect(disk.readdirSync(themes())).toContain('evening-blue.json')
  })

  it('text values that are not the default become one page that is on; the stored values stay for an older build', async () => {
    prefs.setUiPreferences({ textSize: 1.1, bodyFont: 'Inter, 3270 Nerd', lineHeight: 'relaxed' })
    await carry()
    expect(disk.readFileSync(at.join(root, 'pages', 'My look.html'), 'utf8')).toBe(
      '<title>My look</title>\n<style>\n:root {\n  --text-zoom: 1.1;\n  --body-font: Inter, "3270 Nerd";\n  --leading-body: 1.848;\n  --leading-code: 1.68;\n}\n</style>\n',
    )
    expect(prefs.uiPreferences()).toMatchObject({ pages: ['My look'], textSize: 1.1, bodyFont: 'Inter, 3270 Nerd' })
  })

  it('happens once: a page taken off or a theme removed since does not come back', async () => {
    theme('mine', { name: 'Mine', base: 'light', tokens: {} })
    prefs.setUiPreferences({ textSize: 1.25 })
    await carry()
    prefs.setUiPreferences({ pages: [] })
    for (const name of ['mine', 'My look']) await pages.remove(name)
    await carry()
    expect(names()).toEqual(['.removed'])
    expect(prefs.uiPreferences().pages).toEqual([])
  })

  it('with nothing to carry it writes no file, and a theme that does not read is left where it is', async () => {
    theme('half', '{ "name": "Half", "base": ')
    await carry()
    expect((await pages.list()).files).toEqual([])
    expect(prefs.uiPreferences().pages).toEqual([])
  })

  it('writes over no file that is there, in whatever case, and the text still gets a page', async () => {
    disk.mkdirSync(at.join(root, 'pages'))
    for (const name of ['my look', 'Mine']) disk.writeFileSync(at.join(root, 'pages', `${name}.html`), 'theirs')
    theme('mine', { name: 'Mine', base: 'light', tokens: {} })
    prefs.setUiPreferences({ textSize: 1.1 })
    await carry()
    expect(names()).toEqual(['Mine.html', 'My look 2.html', 'my look.html'])
    expect((await pages.read('Mine'))?.text).toBe('theirs')
    expect(prefs.uiPreferences().pages).toEqual(['My look 2'])
  })

  it('what could not be carried is carried at the next start, and once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    theme('mine', { name: 'Mine', base: 'light', tokens: {} })
    prefs.setUiPreferences({ textSize: 1.1 })
    vi.spyOn(disk.promises, 'readdir').mockRejectedValueOnce(Object.assign(new Error('too many open files'), { code: 'EMFILE' }))
    await carry()
    expect(prefs.looksCarried()).toBe(false)
    vi.spyOn(prefs, 'setUiPreferences').mockImplementationOnce(() => { throw new Error('stopped here') })
    await carry()
    await carry()
    expect(names()).toEqual(['My look.html', 'mine.html'])
    expect(prefs.uiPreferences().pages).toEqual(['My look'])
  })

  it('at each start what is shown is watched, also when nothing is left to carry', async () => {
    const follow = vi.spyOn(pages, 'follow').mockImplementation(() => {})
    await carry()
    prefs.setUiPreferences({ pages: ['Big names'] })
    await carry()
    expect(follow.mock.calls.map(([p]) => p.pages)).toEqual([[], ['Big names']])
  })

  it('settings that cannot be read are not written over', async () => {
    store.settings.setAppSetting('ui_preferences', 'not json')
    await carry()
    expect(store.settings.appSetting('ui_preferences')).toBe('not json')
  })
})

describe('the file that is made', () => {
  it('holds every value of the old format, and none that could end the rule or the style', () => {
    const tokens = Object.fromEntries(THEME_TOKENS.map((t) => [t.key, 'red']))
    const all = themePage('a', JSON.stringify({ name: 'A', base: 'dark', tokens }))!
    for (const { cssVar } of THEME_TOKENS) expect(all).toContain(`  ${cssVar}: red;\n`)
    const odd = themePage('a', JSON.stringify({ name: '</title><script>', tokens: { ink: 'red } body { display: none', 'ink-muted': '</style><script>', 'ink-faint': 'rgb(', danger: 3, 'danger-bg': '#101820 /* soft', focus: '"red' } }))!
    expect(readPage(odd)).toMatchObject({ base: 'dark', leftOut: [] })
    expect(odd).not.toMatch(/^ {2}--color-(ink|danger|focus)/m)
  })

  it('is none for someone who changed nothing', () => {
    expect(textPage({ textSize: 1, bodyFont: '', codeFont: ' , ', lineHeight: 'normal' })).toBeNull()
  })
})
