import type { Page } from '@playwright/test'

type Pressed = { __heldFocusWhenPressed?: boolean }

export const pressWhenDrawn = (page: Page, testId: string, key: string): Promise<void> =>
  page.evaluate(
    ([id, pressed]) => {
      const watch = new MutationObserver(() => {
        const drawn = document.querySelector(`[data-testid="${id}"]`)
        if (!drawn) return
        watch.disconnect()
        const focused = document.activeElement ?? document.body
        ;(window as Pressed).__heldFocusWhenPressed = drawn.contains(focused)
        focused.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true }))
      })
      watch.observe(document.body, { childList: true, subtree: true })
    },
    [testId, key] as const,
  )

export const heldFocusWhenPressed = (page: Page): Promise<boolean | undefined> =>
  page.evaluate(() => (window as Pressed).__heldFocusWhenPressed)
