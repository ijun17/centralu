/**
 * The record methods that may change a field of a row that crosses a link (`MailRowState`, or the sender it is routed by): after each, the
 * mail store's listener (`MailStore.tellChanges`) is told. Every other method of a repository is a read or changes no such field, as
 * mail-watched.test.ts lists them
 */
export const MUTATORS = new Set([
  'insert', 'repoint', 'markAttempt', 'markDelivered', 'markRead', 'failedTry', 'takeBack', 'undeliver', 'deleteRows', 'settle', 'answer', 'handledWhy',
  'answerHeld', 'answerDropped', 'markReleased', 'moveRows', 'moveRole', 'purgeParty', 'sweep', 'mergeAcross',
])

function watch(repository: object, changed: () => void): object {
  return new Proxy(repository, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof value !== 'function') return value
      if (typeof key !== 'string' || !MUTATORS.has(key)) return (...args: unknown[]): unknown => Reflect.apply(value, target, args)
      return (...args: unknown[]): unknown => {
        const out: unknown = Reflect.apply(value, target, args)
        changed()
        return out
      }
    },
  })
}

/**
 * The mail store, telling `changed` after each change (#2067 item 2): the one place every change of the mail passes. Every
 * repository the store holds is watched as it is read, whatever its name, so one added to `MailStore` cannot be missed
 */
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
