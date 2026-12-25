import type { MiniappInfo } from '@cc/protocol/client'
import { MiniappIcon } from '../../../components/MiniappIcon.jsx'

const DRAWING_TO_ITS_FRAME = 16 / 13.7

export function MiniappMark({ miniapp, size }: { miniapp: Pick<MiniappInfo, 'icon'>; size: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <MiniappIcon miniapp={miniapp} size={size} drawnSize={Math.round(size * DRAWING_TO_ITS_FRAME)} />
    </span>
  )
}
