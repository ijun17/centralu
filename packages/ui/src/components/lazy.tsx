import { useLayoutEffect, type ComponentType } from 'react'
import { create } from 'zustand'

export function lazyComponent<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const useLoaded = create<{ Part?: ComponentType<P>; error?: Error }>(() => ({}))
  return function Loaded(props: P) {
    const { Part, error } = useLoaded()
    useLayoutEffect(() => {
      if (!Part) load().then((Part) => useLoaded.setState({ Part }), (error: Error) => useLoaded.setState({ error }))
    }, [Part])
    if (error) throw error
    return Part ? <Part {...props} /> : null
  }
}
