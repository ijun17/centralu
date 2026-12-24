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

test('ArrowUp recalls history from the end of a first row shorter than the one below it (#3086)', async ({ page }) => {
  const input = page.getByTestId('prompt-input')
  await page.goto('/?demo')
  await input.fill('sent message')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  const height = () => input.evaluate((el: HTMLTextAreaElement) => el.offsetHeight)
  const one = await height()
  let text = 'a b '
  while ((await height()) === one) await input.fill((text += 'x'))
  await input.press('ArrowUp')
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.value, el.selectionStart])).toEqual([text, 4])
  await input.press('ArrowUp')
  await expect(input).toHaveValue('sent message')
})

test('an ArrowUp with a modifier that leaves the caret does not count as a step to the first row (#3086)', async ({ page }) => {
  const input = page.getByTestId('prompt-input')
  await page.goto('/?demo')
  await input.fill('sent message')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  const text = 'word '.repeat(60)
  await input.fill(text)
  const second = await input.evaluate((el: HTMLTextAreaElement) => {
    const { lineHeight } = getComputedStyle(el)
    const box = el.getBoundingClientRect()
    return { x: box.width / 2, y: parseFloat(getComputedStyle(el).paddingTop) + parseFloat(lineHeight) * 1.5 }
  })
  await input.click({ position: second })
  await input.evaluate((el: HTMLTextAreaElement) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })))
  await input.press('ArrowUp')
  await expect(input).toHaveValue(text)
})
