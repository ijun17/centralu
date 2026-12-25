export function oneAtATime(): (ask: () => void | Promise<void>) => void {
  let asking = false
  return (ask) => {
    if (asking) return
    asking = true
    void (async () => ask())().finally(() => {
      asking = false
    })
  }
}
