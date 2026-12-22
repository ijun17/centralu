export function keptFor<T>(ms: number, ask: () => Promise<T>, now: () => number = Date.now): (() => Promise<T>) & { forget(): void } {
  let kept: { at: number; answer: Promise<T> } | null = null
  const get = () => {
    if (kept && now() - kept.at < ms) return kept.answer
    const answer = ask()
    const mine = { at: now(), answer }
    kept = mine
    const drop = () => {
      if (kept === mine) kept = null
    }
    void answer.then((a) => {
      if (a === null) drop()
    }, drop)
    return answer
  }
  return Object.assign(get, { forget: () => void (kept = null) })
}
