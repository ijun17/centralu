export function deliver<A extends unknown[]>(handlers: Iterable<(...v: A) => void>, ...value: A): void {
  for (const h of handlers) {
    try {
      h(...value)
    } catch (e) {
      console.error('A subscriber of the host connection threw', e)
    }
  }
}
