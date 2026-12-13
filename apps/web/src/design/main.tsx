import { createRoot } from 'react-dom/client'
import { createMockPlatform } from '@cc/platform/mock'
import { useStore } from '../../../../packages/ui/src/store/store.js'
import { seedConversation } from './conversation.js'
import { Shell } from './Shell.js'
import '../../../../packages/ui/src/styles/index.css'

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')
const platform = createMockPlatform()
window.__mock = platform
window.__store = useStore
await seedConversation(platform)
await useStore.getState().attach(platform)
createRoot(rootElement).render(<Shell platform={platform} />)
