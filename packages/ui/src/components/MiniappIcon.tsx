import { useMemo, useState } from 'react'
import type { MiniappInfo } from '@cc/protocol/client'
import { AppIcon } from './icons.jsx'

export function MiniappIcon({ miniapp, size = 13, drawnSize = size }: { miniapp: Pick<MiniappInfo, 'icon'> | undefined; size?: number; drawnSize?: number }) {
  const icon = miniapp?.icon
  const src = useMemo(() => (icon ? `data:${icon.mime};base64,${icon.data}` : null), [icon])
  const [unreadable, setUnreadable] = useState<string | null>(null)
  if (src === null || src === unreadable) return <AppIcon size={drawnSize} />
  return <img src={src} alt="" width={size} height={size} draggable={false} className="shrink-0 object-contain" onError={() => setUnreadable(src)} data-testid="miniapp-icon" />
}
