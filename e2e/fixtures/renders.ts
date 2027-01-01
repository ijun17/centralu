import type { Page } from '@playwright/test'

export async function countRenders(page: Page, names: string[]): Promise<void> {
  await page.addInitScript((NAMES) => {
    const w = window as never as { __renders: Record<string, number>; __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
    w.__renders = Object.fromEntries(NAMES.map((n) => [n, 0]))
    let seen = new Set<unknown>()
    const nameOf = (f: any): string | undefined => f.type?.displayName ?? f.type?.name ?? f.elementType?.type?.name
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      isDisabled: false,
      supportsFiber: true,
      supportsFlight: false,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => {},
      sub: () => {},
      on: () => {},
      off: () => {},
      emit: () => {},
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: (_: unknown, root: any) => {
        const now = new Set<unknown>()
        const walk = (f: any) => {
          for (; f; f = f.sibling) {
            const name = nameOf(f)
            if (name && NAMES.includes(name)) {
              now.add(f)
              if (!seen.has(f) && f.flags & 1) w.__renders[name]! += 1
            }
            walk(f.child)
          }
        }
        walk(root.current)
        seen = now
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      setStrictMode: () => {},
    }
  }, names)
}

export const rendersSince = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(() => {
    const w = window as never as { __renders: Record<string, number> }
    const seen = { ...w.__renders }
    for (const name of Object.keys(seen)) w.__renders[name] = 0
    return seen
  })
