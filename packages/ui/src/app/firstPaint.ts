import { applyCachedLook } from './theme.js'

const FONT_WAIT_MS = 3000

export function prepareFirstPaint(doc: Pick<Document, 'fonts'> = document, waitMs = FONT_WAIT_MS): Promise<void> {
  applyCachedLook()
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    Promise.allSettled([...(doc.fonts ?? [])].map((face) => face.load())).then(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    }),
  ]).finally(() => clearTimeout(timer))
}
