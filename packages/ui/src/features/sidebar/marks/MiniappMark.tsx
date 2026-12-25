import type { MiniappInfo } from '@cc/protocol/client'
import { MiniappIcon } from '../../../components/MiniappIcon.jsx'

const PICTURE = 14
const DRAWING_TO_ITS_FRAME = 16 / 13.7

export function MiniappMark({ miniapp }: { miniapp: Pick<MiniappInfo, 'icon'> }) {
  return (
    <span className="flex size-[17px] shrink-0 items-center justify-center">
      <MiniappIcon miniapp={miniapp} size={PICTURE} drawnSize={Math.round(PICTURE * DRAWING_TO_ITS_FRAME)} />
    </span>
  )
}
