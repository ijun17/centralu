import { THEME_TOKENS, errorMessage, type UiPreferences } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import { parseJson } from '../kernel/json.js'
import { errnoCode } from '../os/errors.js'
import { realOs } from '../os/real.js'
import type { PageFiles } from './pages.js'
import type { UiPreferenceStore } from './ui-preferences.js'

const TEXT_PAGE = 'My look'
const LEADING = { compact: [1.452, 1.32], normal: null, relaxed: [1.848, 1.68] } as const

const rules = (title: string, head: string, values: readonly (readonly [string, string | number])[]): string =>
  `<title>${title.replace(/[<>]/g, '')}</title>\n${head}<style>\n:root {\n${values.map(([name, value]) => `  ${name}: ${value};\n`).join('')}}\n</style>\n`

const fits = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && !/[;{}<"'\\]|\/\*/.test(value) && value.split('(').length === value.split(')').length

export function themePage(id: string, text: string): string | null {
  const file = parseJson(text)
  if (!isObj(file)) return null
  const tokens = isObj(file.tokens) ? file.tokens : {}
  const values = THEME_TOKENS.flatMap(({ key, cssVar, follows }) => {
    const value = tokens[key]
    if (fits(value)) return [[cssVar, value.trim()] as const]
    return follows ? [[cssVar, `var(--color-${follows})`] as const] : []
  })
  const name = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : id
  return rules(name, `<meta name="color-scheme" content="${file.base === 'light' ? 'light' : 'dark'}">\n`, values)
}

const families = (written: string): string =>
  written
    .split(',')
    .map((name) => name.replace(/["'\\;{}<]/g, '').trim())
    .filter(Boolean)
    .map((name) => (/^-?[a-z][\w-]*( [a-z][\w-]*)*$/i.test(name) ? name : `"${name}"`))
    .join(', ')

export function textPage({ textSize, bodyFont, codeFont, lineHeight }: Pick<UiPreferences, 'textSize' | 'bodyFont' | 'codeFont' | 'lineHeight'>): string | null {
  const [body, code] = [families(bodyFont), families(codeFont)]
  const leading = LEADING[lineHeight]
  const values = [
    ...(textSize === 1 ? [] : [['--text-zoom', textSize] as const]),
    ...(body ? [['--body-font', body] as const] : []),
    ...(code ? [['--code-font', code] as const] : []),
    ...(leading ? [['--leading-body', leading[0]] as const, ['--leading-code', leading[1]] as const] : []),
  ]
  return values.length ? rules(TEXT_PAGE, '', values) : null
}

async function carryLooks(pages: PageFiles, prefs: UiPreferenceStore, themesDir: string): Promise<void> {
  const { files, paths } = realOs()
  const had = new Set((await pages.names()).map((name) => name.toLowerCase()))
  const old = await files.promises.readdir(themesDir).catch((e: unknown): string[] => {
    if (errnoCode(e) === 'ENOENT') return []
    throw e
  })
  for (const file of old) {
    const id = /^([a-z0-9][a-z0-9-]{0,59})\.json$/.exec(file)?.[1]
    if (!id || had.has(id)) continue
    const json = await files.promises.readFile(paths.path.join(themesDir, file), 'utf8').catch((e: unknown) => console.error(`[pages] the theme file ${file} was not carried over: ${errorMessage(e)}`))
    const text = json === undefined ? null : themePage(id, json)
    if (text !== null) await pages.write(id, text)
  }
  const text = textPage(prefs.uiPreferences())
  let name = TEXT_PAGE
  for (let n = 2; text !== null && had.has(name.toLowerCase()) && (await pages.read(name))?.text !== text; n++) name = `${TEXT_PAGE} ${n}`
  if (text !== null) await pages.write(name, text)
  prefs.setUiPreferences({ pages: text === null ? [] : [name] })
}

export async function startLooks(pages: PageFiles, prefs: UiPreferenceStore, themesDir: string): Promise<void> {
  if (!prefs.looksCarried()) {
    await carryLooks(pages, prefs, themesDir).catch((e: unknown) => console.error(`[pages] themes and text settings were not all carried over, the next start goes on: ${errorMessage(e)}`))
  }
  pages.follow(prefs.uiPreferences())
}
