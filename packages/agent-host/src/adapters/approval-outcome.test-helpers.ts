export async function answerOrCard<T>(call: () => Promise<T>, cards: () => number): Promise<T | 'still asking'> {
  const before = cards()
  let done = false
  const asked = new Promise<'still asking'>((resolve) => {
    const look = () => {
      if (done) return
      if (cards() > before) resolve('still asking')
      else setImmediate(look)
    }
    look()
  })
  try {
    return await Promise.race([call(), asked])
  } finally {
    done = true
  }
}

export function settledNow(p: Promise<unknown>): Promise<'answered' | 'still asking'> {
  return Promise.race([p.then(() => 'answered' as const, () => 'answered' as const), new Promise<'still asking'>((r) => setImmediate(() => r('still asking')))])
}
