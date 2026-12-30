import type { ComponentProps } from 'react'
import { errorMessage } from '@cc/protocol/client'
import { useStore } from '../store/store.js'

export function WebLink({ href, children, ...props }: ComponentProps<'a'> & { href: string }) {
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(e) => {
        const platform = useStore.getState().platform
        if (!platform) return
        e.preventDefault()
        void platform.system.openUrl(href).catch((err: unknown) =>
          useStore.getState().setToast(`Could not open the link: ${errorMessage(err)}`),
        )
      }}
    >
      {children}
    </a>
  )
}
