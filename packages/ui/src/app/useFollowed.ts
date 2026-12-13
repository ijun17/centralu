import { useState } from 'react'

export type Followed = { draft: string; seen: string }

export function followOutside(state: Followed, value: string): Followed {
  return state.seen === value ? state : { draft: value, seen: value }
}

export function useFollowed(value: string): [draft: string, setDraft: (draft: string) => void] {
  const [state, setState] = useState<Followed>({ draft: value, seen: value })
  const current = followOutside(state, value)
  if (current !== state) setState(current)
  return [current.draft, (draft) => setState({ draft, seen: current.seen })]
}
