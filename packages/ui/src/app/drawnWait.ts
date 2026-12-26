export const SETTLE_MS = 500

const onceDrawn = (then: () => void): (() => void) => {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(then)
  })
  return () => cancelAnimationFrame(frame)
}

export function drawnWait(drawn: typeof onceDrawn = onceDrawn) {
  let drawnAt = -Infinity
  let forget = () => {}
  return {
    begin(then: () => void = () => {}): void {
      forget()
      drawnAt = Infinity
      forget = drawn(() => {
        drawnAt = performance.now()
        then()
      })
    },
    end(): void {
      forget()
      drawnAt = -Infinity
    },
    waits: (pressedAt: number): boolean => pressedAt - drawnAt < SETTLE_MS,
  }
}
