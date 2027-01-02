import { errorMessage } from '@cc/protocol/client'
import { useRef, type CSSProperties, type ReactNode } from 'react'
import { usePlatform } from '../app/PlatformProvider.jsx'
import { useStore } from '../store/store.js'

export function DragRegion({
  as: Region = 'div',
  children,
  className,
  style,
  testId,
}: {
  as?: 'div' | 'top-bar' | 'chat-header' | 'project-header'
  children?: ReactNode
  className?: string
  style?: CSSProperties
  testId?: string
}) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const warned = useRef(false)

  return (
    <Region
      className={className}
      style={style}
      data-testid={testId}
      data-tauri-drag-region="true"
      onMouseDown={(e) => {
        if (e.button !== 0) return
        const el = e.target as HTMLElement
        if (!e.currentTarget.contains(el)) return
        if (el.closest('button, a, input, textarea, select, label, [role="button"], [data-no-drag]')) return
        if (e.detail >= 2) return
        e.preventDefault()
        if (el.hasAttribute('data-tauri-drag-region') && el.getAttribute('data-tauri-drag-region') !== 'false') {
          const was = el.getAttribute('data-tauri-drag-region') ?? ''
          el.setAttribute('data-tauri-drag-region', 'false')
          setTimeout(() => el.setAttribute('data-tauri-drag-region', was), 0)
        }
        void platform.system.startWindowDrag().catch((err: unknown) => {
          if (warned.current) return
          warned.current = true
          setToast(`Could not move window: ${errorMessage(err)}`)
        })
      }}
      onDoubleClick={(e) => {
        const el = e.target as HTMLElement
        if (el.closest('button, a, input, textarea, select, label')) return
      }}
    >
      {children}
    </Region>
  )
}
