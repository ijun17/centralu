export type FetchCall = { url: string; init: RequestInit }

/** A fetch that answers every request with `status` and `body`, writing down each request it is given */
export function answering(status: number, body: string, calls: FetchCall[] = []): typeof fetch {
  return async (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} })
    return new Response(body, { status })
  }
}
