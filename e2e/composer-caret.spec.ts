import { expect, test } from '@playwright/test'

const WORD_COUNTS = Array.from({ length: 71 }, (_, i) => 20 + i)

test('ArrowUp moves the caret on every wrapped line before it recalls history, at any text length (#744)', async ({ page }) => {
  test.setTimeout(120_000)
  const input = page.getByTestId('prompt-input')
  await page.goto('/?demo')
  await expect(page.getByTestId('chat-stream')).toBeVisible()
  const send = async () => {
    await input.fill('sent message')
    await input.press('Enter')
    await expect(input).toHaveValue('')
  }

  const state = () =>
    input.evaluate((el: HTMLTextAreaElement) => {
      const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(el)
      return {
        value: el.value,
        caret: el.selectionStart,
        rows: Math.round((el.scrollHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)) / parseFloat(lineHeight)),
      }
    })

  const wrong: string[] = []
  const rowsSeen = new Set<number>()
  for (const count of WORD_COUNTS) {
    await send()
    const long = Array.from({ length: count }, (_, i) => `word${i}`).join(' ')
    await input.fill(long)
    const { rows } = await state()
    rowsSeen.add(rows)
    let moved = 0
    for (let i = 1; i < rows; i++) {
      const before = (await state()).caret!
      await input.press('ArrowUp')
      const after = await state()
      if (after.value !== long || after.caret! >= before) break
      moved++
    }
    if (moved !== rows - 1) {
      wrong.push(`${count} words: ${rows} rows, the caret moved on ${moved} of ${rows - 1} presses`)
      continue
    }
    await input.press('ArrowUp')
    if ((await state()).value !== 'sent message') wrong.push(`${count} words: ArrowUp on the first row did not recall history`)
  }
  expect(rowsSeen.size).toBeGreaterThan(4)
  expect(wrong).toEqual([])
})
