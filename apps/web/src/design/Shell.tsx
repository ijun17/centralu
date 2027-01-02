import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { DEFAULT_UI_PREFERENCES, looksOf, type PageFile } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider } from '../../../../packages/ui/src/app/PlatformProvider.js'
import { applyLook, lookOf } from '../../../../packages/ui/src/app/theme.js'
import { Segmented } from '../../../../packages/ui/src/components/Segmented.js'
import { ENTRIES } from './entries.js'
import { entryId, EntryView } from './EntryView.js'
import { Nav } from './Nav.js'
import { TOKEN_PAGES } from './TokenPages.js'

export function Shell({ platform }: { platform: Platform }) {
  const [files, setFiles] = useState<readonly PageFile[]>([])
  const [id, setId] = useState('')
  useEffect(() => {
    void platform.pages.list().then((read) => setFiles(read.files))
  }, [platform])
  const theme = useMemo(() => lookOf({ ...DEFAULT_UI_PREFERENCES, themeDark: id }, files), [id, files])
  useLayoutEffect(() => applyLook(theme), [theme])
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
            <Segmented label="Theme" size="sm" layout="wrap" value={theme.id} onChange={setId} options={looksOf(files).themes.map((t) => ({ value: t.id, label: t.name }))} />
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
