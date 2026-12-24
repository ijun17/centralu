import { applyCachedTheme } from './theme.js'
import { applyCachedTypography } from './typography.js'

const FONT_WAIT_MS = 3000

export function prepareFirstPaint(doc: Pick<Document, 'fonts'> = document, waitMs = FONT_WAIT_MS): Promise<void> {
  applyCachedTheme()
  applyCachedTypography()
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    Promise.all([...(doc.fonts ?? [])].map((face) => face.load())).then(
      () => {},
      () => {},
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    }),
  ]).finally(() => clearTimeout(timer))
}
