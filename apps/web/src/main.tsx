import { createRoot } from 'react-dom/client'
import { App, keepDraftsIn, prepareFirstPaint, useStore } from '@cc/ui'
import { createWebPlatform } from '@cc/platform/web'
import { createMockPlatform } from '@cc/platform/mock'
import type { Platform } from '@cc/platform/ports'
import { startPlatform } from './bootstrap.js'
import { besideTheApp, devTabOf, NotConnectedBanner } from './dev-tab.js'
import '../../../packages/ui/src/styles/index.css'

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')

const firstPaint = prepareFirstPaint()

const params = new URLSearchParams(location.search)
const demo = params.get('demo')
const root = createRoot(rootElement)
const tab = devTabOf(location, sessionStorage, history)
const started = startPlatform<Platform>(location.search, tab ?? import.meta.env, {
  mock: seedMock,
  host: (options) => (tab ? besideTheApp(createWebPlatform(options), sessionStorage) : createWebPlatform(options)),
})

function seedMock(): Platform {
  const mock = createMockPlatform()
  window.__mock = mock
  window.__store = useStore
  return mock
}

if (started.error) {
  root.render(
    <main className="flex min-h-screen items-center justify-center bg-base p-6 text-ink">
      <section className="max-w-xl rounded-lg border border-line bg-surface-raised p-5" role="alert" data-testid="startup-error">
        <p className="readout text-xs uppercase tracking-caps text-ink-muted">Centralu startup blocked</p>
        <h1 className="mt-2 text-display font-semibold">Host token is required</h1>
        <p className="mt-2 text-md text-ink-faint">{started.error.message}</p>
        <p className="mt-3 text-sm text-ink-faint">With pnpm dev:live, open this page from Centralu: search for “Open the dev tab”. Use ?mock=1 or ?demo for browser-only mock mode, or start your own host and set VITE_HOST_TOKEN.</p>
      </section>
    </main>,
  )
} else {
  if (demo !== null) {
    const { seedDemo, isDemoScene } = await import('@cc/platform/mock/demo')
    await seedDemo(started.platform as never, isDemoScene(demo) ? demo : 'focus')
  }

  if (tab) keepDraftsIn(sessionStorage)
  await firstPaint
  root.render(<App platform={started.platform} banner={tab && <NotConnectedBanner events={started.platform.events} />} />)
}
