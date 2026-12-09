import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { pickableThemes, type ThemeFileEntry } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider } from '../../../../packages/ui/src/app/PlatformProvider.js'
import { applyTheme, resolveSide } from '../../../../packages/ui/src/app/theme.js'
import { Segmented } from '../../../../packages/ui/src/components/Segmented.js'
import { ENTRIES } from './entries.js'
import { entryId, EntryView } from './EntryView.js'
import { Nav } from './Nav.js'
import { TOKEN_PAGES } from './TokenPages.js'

/**
 * The gallery's frame: the contents on the left, the theme picker above, the token pages and the entries below it in one scroll. A picked
 * theme goes on `<html>` the way the app applies one (app/theme.ts), so the pages read it as the app would.
 */
export function Shell({ platform }: { platform: Platform }) {
  const [files, setFiles] = useState<readonly ThemeFileEntry[]>([])
  // Nothing picked yet: an id that names nothing is the dark side's default preset (resolveSide)
  const [id, setId] = useState('')
  useEffect(() => {
    void platform.themes.list().then(setFiles)
  }, [platform])
  const theme = useMemo(() => resolveSide('dark', id, files), [id, files])
  // Before the pages' own effects read the computed values: layout effects all run before any passive one
  useLayoutEffect(() => applyTheme(theme), [theme])
  return (
    <PlatformProvider platform={platform}>
      <div className="flex h-screen bg-surface-floor text-ink">
        <Nav
          groups={[
            { title: 'Foundations', pages: TOKEN_PAGES },
            { title: 'Components', pages: ENTRIES.map((e) => ({ id: entryId(e), title: e.name })) },
          ]}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center gap-3 border-b border-line-chrome px-6 py-2">
            <Segmented label="Theme" size="sm" layout="wrap" value={theme.id} onChange={setId} options={pickableThemes(files).map((t) => ({ value: t.id, label: t.name }))} />
          </header>
          <main className="flex-1 overflow-y-auto px-8 py-6">
            {TOKEN_PAGES.map(({ id: pageId, title, Page }) => (
              <section key={pageId} id={pageId} className="pb-10">
                <h1 className="pb-3 text-display font-semibold">{title}</h1>
                <Page theme={theme} />
              </section>
            ))}
            {ENTRIES.map((e) => (
              <section key={e.name} id={entryId(e)} className="pb-10">
                <h1 className="pb-1 text-display font-semibold">{[e.name, ...e.also].join(', ')}</h1>
                <EntryView entry={e} />
              </section>
            ))}
          </main>
        </div>
      </div>
    </PlatformProvider>
  )
}
