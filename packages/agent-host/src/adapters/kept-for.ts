/**
 * `ask`, answered once for `ms` (a CLI's `--version`, which pickers ask on every open): callers in that time share the one
 * answer, the one still coming too. A failed answer is not kept, nor a null one (the CLI not found), so a tool installed
 * since is found at the next ask
 */
export function keptFor<T>(ms: number, ask: () => Promise<T>, now: () => number = Date.now): () => Promise<T> {
  let kept: { at: number; answer: Promise<T> } | null = null
  return () => {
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
}
