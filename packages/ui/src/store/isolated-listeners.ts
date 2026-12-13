import type { StateCreator } from 'zustand'

export const isolatedListeners =
  <T>(init: StateCreator<T>): StateCreator<T> =>
  (set, get, api) => {
    const subscribe = api.subscribe
    api.subscribe = (listener) =>
      subscribe((state, previous) => {
        try {
          listener(state, previous)
        } catch (err) {
          console.error('A store listener threw', err)
          queueMicrotask(() => {
            throw err
          })
        }
      })
    return init(set, get, api)
  }
