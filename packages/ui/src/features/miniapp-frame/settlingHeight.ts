export const QUIET_FRAMES = 60

export function settlingHeight(): (asked: number, frameWidth: number) => number {
  let height: number | null = null
  let width = 0
  let shrunk = false
  let growOnly = false
  let framesToQuiet = 0

  const startAfresh = () => {
    height = null
    shrunk = false
    growOnly = false
  }

  const countFrame = () => {
    framesToQuiet -= 1
    if (framesToQuiet > 0) requestAnimationFrame(countFrame)
    else startAfresh()
  }

  return (asked, frameWidth) => {
    if (framesToQuiet === 0) requestAnimationFrame(countFrame)
    framesToQuiet = QUIET_FRAMES
    if (frameWidth !== width) startAfresh()
    width = frameWidth
    const from = height ?? asked
    if (shrunk && asked > from) growOnly = true
    if (asked < from) shrunk = true
    height = growOnly ? Math.max(from, asked) : asked
    return height
  }
}
