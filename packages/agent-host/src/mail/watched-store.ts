import type { MailStore } from '../dev-services/store/mailbox.js'

/** The record methods that may change a field of a row that crosses a link (`MailRowState`): after each, `MailAcross.changed` compares those rows again */
const MUTATORS = new Set([
  'insert', 'markAttempt', 'markDelivered', 'markRead', 'failedTry', 'takeBack', 'undeliver', 'deleteRows', 'settle', 'handledWhy', 'answerHeld',
  'answerDropped', 'markReleased', 'moveRows', 'moveRole', 'purgeParty', 'sweep', 'mergeAcross',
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
export function watched(store: MailStore, changed: () => void): MailStore {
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
