export type SettledHere = { id: string }

type Settled = { settledHere: SettledHere | null }

export const unsettled = (s: Settled, id: string): Settled => ({ settledHere: s.settledHere?.id === id ? null : s.settledHere })
