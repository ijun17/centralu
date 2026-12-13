type Joined<P, R extends Record<keyof P, unknown>> = {
  readonly [K in keyof P]: { readonly params: P[K]; readonly result: R[K] }
}

export function methodsOf<P extends Record<string, unknown>, R extends Record<keyof P, unknown>>(
  params: P,
  results: R & { readonly [K in keyof R]: K extends keyof P ? unknown : never },
): Joined<P, R> {
  const resultOf = new Map<string, unknown>(Object.entries(results))
  const joined: Record<string, { params: unknown; result: unknown }> = {}
  for (const [k, p] of Object.entries(params)) {
    const result = resultOf.get(k)
    if (!result) throw new Error(`methodsOf: no result schema for ${k}`)
    joined[k] = { params: p, result }
  }
  if (!pairsEvery<P, R>(joined, params)) throw new Error('methodsOf: the halves name different methods')
  return joined
}

function pairsEvery<P extends Record<string, unknown>, R extends Record<keyof P, unknown>>(
  joined: Record<string, unknown>,
  params: P,
): joined is Joined<P, R> {
  return Object.keys(params).every((k) => k in joined)
}
