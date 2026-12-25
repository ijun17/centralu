const FRAME_WIDTH = 100

let follows: boolean | null = null

function framesFollowZoom(): boolean {
  if (follows === null) {
    const frame = document.createElement('iframe')
    frame.style.cssText = `position:absolute;visibility:hidden;border:0;width:${FRAME_WIDTH}px;zoom:2`
    document.body.append(frame)
    follows = frame.contentDocument?.documentElement.clientWidth === FRAME_WIDTH
    frame.remove()
  }
  return follows
}

export function pageZoom(textSize: number): number {
  return framesFollowZoom() ? 1 : textSize
}
