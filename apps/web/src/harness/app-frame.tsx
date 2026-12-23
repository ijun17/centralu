import { createRef, useSyncExternalStore, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import { MiniappFrame, PlatformProvider, applyTypography, typographyOf, useStore, type MiniappFrameHandle, type MiniappFrameProps } from '@cc/ui'
import { createMockPlatform } from '@cc/platform/mock'
import type { AppViewFrame } from '@cc/platform/ports'
import '../../../../packages/ui/src/styles/index.css'

type Mounted = { key: string; props: MiniappFrameProps; ref: RefObject<MiniappFrameHandle | null> }

declare global {
  interface Window {
    __viewFrame?: (appId: string, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }) => Promise<AppViewFrame>
    __appFrame?: {
      mount(key: string, props: MiniappFrameProps): void
      update(key: string, patch: Partial<MiniappFrameProps>): void
      close(key: string): Promise<string>
      drop(key: string): void
      events: { kind: string; key: string; value: unknown }[]
    }
  }
}

const mock = createMockPlatform()
window.__mock = mock
window.__store = useStore
;(window as never as { __typography: unknown }).__typography = (prefs: Parameters<typeof typographyOf>[0]) => applyTypography(typographyOf(prefs))
mock.viewFrameProvider = (appId, instanceId, opts) => {
  if (!window.__viewFrame) throw new Error('No view host is attached to this harness')
  return window.__viewFrame(appId, instanceId, opts)
}
void useStore.getState().attach(mock)

let frames: Mounted[] = []
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const events: { kind: string; key: string; value: unknown }[] = []

window.__appFrame = {
  events,
  mount(key, props) {
    frames = [...frames.filter((f) => f.key !== key), { key, props, ref: createRef<MiniappFrameHandle>() }]
    emit()
  },
  update(key, patch) {
    frames = frames.map((f) => (f.key === key ? { ...f, props: { ...f.props, ...patch } } : f))
    emit()
  },
  async close(key) {
    const f = frames.find((x) => x.key === key)
    const outcome = (await f?.ref.current?.teardown()) ?? 'missing'
    events.push({ kind: 'teardown', key, value: outcome })
    frames = frames.filter((x) => x.key !== key)
    emit()
    return outcome
  },
  drop(key) {
    frames = frames.filter((x) => x.key !== key)
    emit()
  },
}

function Harness() {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => frames,
  )
  return (
    <main className="min-h-screen bg-surface-floor p-4 text-ink">
      {list.map((f) => (
        <section key={f.key} data-testid={`frame-${f.key}`} className="mb-4">
          <MiniappFrame
            ref={f.ref}
            {...f.props}
            onMessage={(m) => {
              events.push({ kind: 'message', key: f.key, value: m })
            }}
          />
        </section>
      ))}
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Root element #root not found')
createRoot(root).render(
  <PlatformProvider platform={mock}>
    <Harness />
  </PlatformProvider>,
)
