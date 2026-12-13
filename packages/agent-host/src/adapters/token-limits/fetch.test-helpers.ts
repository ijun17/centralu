export type FetchCall = { url: string; init: RequestInit }

export function answering(status: number, body: string, calls: FetchCall[] = []): typeof fetch {
  return async (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} })
    return new Response(body, { status })
  }
}
