import { createRoot } from 'react-dom/client'
import { createMockPlatform } from '@cc/platform/mock'
import { useStore } from '../../../../packages/ui/src/store/store.js'
import { seedConversation } from './conversation.js'
import { Shell } from './Shell.js'
import '../../../../packages/ui/src/styles/index.css'

/**
 * The design gallery, `pnpm dev` then /design.html: the real components on the real tokens, never a copy of either.
 * Dev only: a build's one input is index.html, so nothing here ships (tooling/design-gallery.test.ts). The components
 * get the mock platform, and its themes folder is the custom themes, the one the app edits under `?mock=1` in the same browser.
 * The store is attached to it with one seeded conversation, for the entries that draw a session; e2e reads both, as under `?mock=1`.
 */
const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')
const platform = createMockPlatform()
window.__mock = platform
window.__store = useStore
await seedConversation(platform)
await useStore.getState().attach(platform)
createRoot(rootElement).render(<Shell platform={platform} />)
