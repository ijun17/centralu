import { useEffect, useRef, type ReactNode } from 'react'
import { OuterLayer, useLayer } from './outerLayer.js'
import { useDismiss } from './useDismiss.js'
import { createPortal } from 'react-dom'
import { useStore } from '../store/store.js'
import { useFocusReturn } from './focusReturn.js'
import { useDialogFocus } from './dialogFocus.js'

export function useOpenLayer(): void {
  useFocusReturn(true)
  useEffect(() => {
    useStore.setState((s) => ({ openLayers: s.openLayers + 1 }))
    return () => useStore.setState((s) => ({ openLayers: Math.max(0, s.openLayers - 1) }))
  }, [])
}

export function Modal({
  onClose,
  children,
  testId,
  align = 'center',
}: {
  onClose: () => void
  children: ReactNode
  testId?: string
  align?: 'center' | 'top'
}) {
  useOpenLayer()
  const panelRef = useRef<HTMLDivElement>(null)
  const { layer } = useLayer(panelRef)
  useDismiss({ onClose, closeOverWindow: false, layer })
  const dialog = useDialogFocus(panelRef)

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-scrim backdrop-blur-[2px] ${
        align === 'top' ? 'items-start pt-[calc(12vh/var(--text-zoom))]' : 'items-center'
      }`}
      onClick={onClose}
      data-testid={testId}
    >
      <dialog-box ref={panelRef} {...dialog} className="block outline-none" onClick={(e) => e.stopPropagation()}>
        <OuterLayer.Provider value={layer}>{children}</OuterLayer.Provider>
      </dialog-box>
    </div>,
    document.body,
  )
}
