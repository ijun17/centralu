import { INTERNAL_DRAG_MIME, markPictureDrag } from '@cc/protocol'

export const MARK_DRAGS = `${markPictureDrag.toString()}
  window.addEventListener('dragstart', function (e) { ${markPictureDrag.name}(e, '${INTERNAL_DRAG_MIME}') }, true)`
