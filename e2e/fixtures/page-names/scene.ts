import type { Page } from '@playwright/test'

export type Scene = (page: Page, look: () => Promise<void>) => Promise<void>
type Names = Record<string, readonly string[]>

export async function neverDrawn(page: Page, names: Names, scene: Scene): Promise<string[]> {
  const drawn = new Map(Object.keys(names).map((name) => [name, new Set<string>()]))
  const onScreen = new Set<string>()
  await scene(page, async () => {
    const found = await page.evaluate(
      (tags) => tags.flatMap((tag) => [...document.querySelectorAll(tag)].filter((el) => el.getClientRects().length > 0).map((el) => [tag, el.getAttributeNames()] as const)),
      Object.keys(names),
    )
    for (const [tag, attributes] of found) {
      onScreen.add(tag)
      for (const attribute of attributes) drawn.get(tag)?.add(attribute)
    }
  })
  return Object.entries(names).flatMap(([name, facts]) => (onScreen.has(name) ? facts.filter((fact) => !drawn.get(name)?.has(fact)).map((fact) => `${name}[${fact}]`) : [name]))
}
