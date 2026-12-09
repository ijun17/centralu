/**
 * A value the assembly wires before it is made (assembly.ts), which sets nothing by assignment: `peek` is `undefined` until it is
 * set, for a reader that does without it; `get` throws then, for one that is only called once the host is made
 */
export type Later<T> = { get(): T; peek(): T | undefined; set(value: T): void }

export function later<T>(name: string): Later<T> {
  let value: T | undefined
  return {
    get: () => {
      if (value === undefined) throw new Error(`${name} was read before the assembly made it (assembly.ts)`)
      return value
    },
    peek: () => value,
    set: (v) => void (value = v),
  }
}
