import type { ThemeFileEntry } from '@cc/protocol/client'
import { isRecord, parseThemeFile, formatThemeFile, freeThemeId, isPresetThemeId, presetIdRefusal } from '@cc/protocol/client'
import type { HostCalls, DesktopFilesPort } from '../ports/index.js'
import type { Emit } from './event-bus.js'
import { readStored, writeStored } from './stored.js'
import { mockError } from './mock-error.js'

export class ThemesMock {
  themeFiles = new Map<string, string>()
  themeImportSources = new Map<string, string>()
  readonly revealedThemes: string[] = []

  writeThemeFile(id: string, text: string): void {
    this.themeFiles.set(id, text)
    this.persistThemes()
    this.emit({ type: 'themes_changed' })
  }

  private themesLoaded = false
  private loadThemes(): void {
    if (this.themesLoaded) return
    this.themesLoaded = true
    const stored = readStored('cc-mock-themes')
    if (isRecord(stored)) for (const [id, text] of Object.entries(stored)) if (typeof text === 'string' && !this.themeFiles.has(id)) this.themeFiles.set(id, text)
  }
  private persistThemes(): void {
    writeStored('cc-mock-themes', Object.fromEntries(this.themeFiles))
  }

  private themeEntry(id: string): ThemeFileEntry {
    return parseThemeFile(id, `/mock/data/themes/${id}.json`, this.themeFiles.get(id) ?? '')
  }

  readonly themes: HostCalls['themes'] = {
    list: async () => {
      this.loadThemes()
      return [...this.themeFiles.keys()].sort().map((id) => this.themeEntry(id))
    },
    save: async ({ id, content }) => {
      const target = id ?? freeThemeId(content.name, (id) => this.themeFiles.has(id))
      if (id !== null && isPresetThemeId(id) && !this.themeFiles.has(id)) throw mockError(presetIdRefusal(id))
      this.writeThemeFile(target, formatThemeFile(content))
      return this.themeEntry(target)
    },
    import: async ({ path }) => {
      const text = this.themeImportSources.get(path)
      if (text === undefined) throw mockError(`No such file: ${path}`)
      const parsed = parseThemeFile('import', path, text)
      if (parsed.broken) throw mockError(parsed.problems[0] ?? 'Not a theme file.')
      const id = freeThemeId(parsed.name, (id) => this.themeFiles.has(id))
      this.writeThemeFile(id, text)
      return this.themeEntry(id)
    },
  }

  readonly desktopFiles: Pick<DesktopFilesPort, 'removeTheme' | 'revealTheme'> = {
    removeTheme: async (id: string) => {
      this.themeFiles.delete(id)
      this.persistThemes()
      this.emit({ type: 'themes_changed' })
      return { supported: true }
    },
    revealTheme: async (id: string) => {
      this.revealedThemes.push(id)
      return { supported: true }
    },
  }

  constructor(
    private readonly emit: Emit,
  ) {}
}
