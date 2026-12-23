import { useMemo, useState } from 'react'
import type { ExternalAppInfo } from '@cc/protocol/client'
import { AppIcon } from './icons.jsx'

export function MiniappIcon({ miniapp, size = 13 }: { miniapp: Pick<ExternalAppInfo, 'icon'> | undefined; size?: number }) {
  const icon = miniapp?.icon
  const src = useMemo(() => (icon ? `data:${icon.mime};base64,${icon.data}` : null), [icon])
  const [unreadable, setUnreadable] = useState<string | null>(null)
  if (src === null || src === unreadable) return <AppIcon size={size} />
  return <img src={src} alt="" width={size} height={size} draggable={false} className="shrink-0 object-contain" onError={() => setUnreadable(src)} data-testid="miniapp-icon" />
}
