export const MUTATORS = new Set([
  'insert', 'repoint', 'markDelivered', 'markRead', 'undeliver', 'releaseGone', 'settle', 'answer',
  'answerHeld', 'answerDropped', 'markReleased', 'moveRows', 'renameRow', 'moveRole', 'mergeAcross',
])

const changedNothing = (out: unknown): boolean => out === 0 || out === false || (Array.isArray(out) && out.length === 0)

function watch(repository: object, changed: () => void): object {
  return new Proxy(repository, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof value !== 'function') return value
      if (typeof key !== 'string' || !MUTATORS.has(key)) return (...args: unknown[]): unknown => Reflect.apply(value, target, args)
      return (...args: unknown[]): unknown => {
        const out: unknown = Reflect.apply(value, target, args)
        if (!changedNothing(out)) changed()
        return out
      }
    },
  })
}

export function watched<S extends object>(store: S, changed: () => void): S {
  const repositories = new Map<PropertyKey, object>()
  return new Proxy(store, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof value !== 'object' || value === null) return value
      const known = repositories.get(key)
      if (known) return known
      const fresh = watch(value, changed)
      repositories.set(key, fresh)
      return fresh
    },
  })
}
