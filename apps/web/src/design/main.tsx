import { createRoot } from 'react-dom/client'
import { createMockPlatform } from '@cc/platform/mock'
import { Shell } from './Shell.js'
import '../../../../packages/ui/src/styles/index.css'

/**
 * The design gallery, `pnpm dev` then /design.html: the real components on the real tokens, never a copy of either.
 * Dev only: a build's one input is index.html, so nothing here ships (tooling/design-gallery.test.ts). The components
 * get the mock platform, and its themes folder is the custom themes, the one the app edits under `?mock=1` in the same browser.
 */
const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')
createRoot(rootElement).render(<Shell platform={createMockPlatform()} />)
