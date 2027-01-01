import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

test.use({ timezoneId: 'UTC' })

const HOUR = 3_600_000
const store = (page: Page) => page.evaluate(() => (window as any).__store.getState() as { schedulesOpen: boolean; inboxOpen: boolean })
const seed = (page: Page, spec: object): Promise<string> => page.evaluate((s) => (window as any).__mock.mockSchedules.seed(s) as string, spec)
const kept = (page: Page, id: string) => page.evaluate((i) => [...(window as any).__mock.mockSchedules.kept.values()].find((s: { id: string }) => s.id === i) as { text: string; every?: string; at?: string; to: { kind: string; sessionId: string | null; projectId: string | null } } | undefined, id)
const list = (page: Page) => page.getByTestId('schedules')
const count = (page: Page) => page.getByTestId('clock-count')
const row = (page: Page, id: string) => page.getByTestId(`schedule-${id}`)
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName)

async function tabTo(page: Page, testId: string) {
  for (let i = 0; i < 20 && (await focused(page)) !== testId; i++) await page.keyboard.press('Tab')
  expect(await focused(page)).toBe(testId)
}

async function openList(page: Page) {
  await page.getByTestId('clock').click()
  await expect(list(page)).toBeVisible()
}

test('with keys alone: the clock opens the list, a row unfolds, Delete asks, and the keyboard stays in the list', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const first = await seed(page, { text: 'Count the words' })
  const second = await seed(page, { text: 'Look at the new issues', next: Date.now() + 30 * HOUR })
  await expect(count(page)).toHaveText('2')
  await page.getByTestId('clock').focus()
  await page.keyboard.press('Enter')
  await expect(list(page)).toBeFocused()
  await tabTo(page, `schedule-${first}`)
  await page.keyboard.press('Enter')
  await expect(row(page, first)).toHaveAttribute('aria-expanded', 'true')
  await tabTo(page, `schedule-delete-${first}`)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`schedule-confirm-${first}`)).toContainText('Delete this schedule?')
  expect(await kept(page, first)).toBeDefined()
  await tabTo(page, `schedule-confirm-${first}-yes`)
  await page.keyboard.press('Enter')
  await expect(row(page, first)).toHaveCount(0)
  await expect(row(page, second)).toBeVisible()
  await expect(count(page)).toHaveText('1')
  expect(await list(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(list(page)).toHaveCount(0)
  await expect(page.getByTestId('clock')).toBeFocused()
})

test('with keys alone: a schedule is written, left with Escape, found again as typed and saved', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const session = await newSession(page, 'alpha')
  await page.getByTestId('clock').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('schedules-empty')).toBeVisible()
  await tabTo(page, 'schedule-new')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('schedule-text')).toBeFocused()
  await expect(page.getByTestId('schedule-save')).toBeDisabled()
  await page.keyboard.type('Count the words of the draft')
  await page.keyboard.press('Escape')
  await expect(list(page)).toHaveCount(0)
  await expect(page.getByTestId('clock')).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(page.getByTestId('schedule-text')).toHaveValue('Count the words of the draft')
  await expect(page.getByTestId('schedule-text')).toBeFocused()
  await tabTo(page, 'schedule-to-new')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('schedule-target')).toHaveValue(session)
  await tabTo(page, 'schedule-save')
  await page.keyboard.press('Enter')
  const made = list(page).locator('[data-testid^="schedule-s_"]').first()
  await expect(made).toContainText('Count the words of the draft')
  await expect(count(page)).toHaveText('1')
  expect(await list(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
  const id = (await made.getAttribute('data-testid'))!.slice('schedule-'.length)
  expect(await kept(page, id)).toMatchObject({ every: '0 9 * * *', to: { kind: 'session', sessionId: session } })
})

test('Enter in a field saves the form, and the keyboard goes on in the list', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await openList(page)
  await page.getByTestId('schedule-new').click()
  await page.getByTestId('schedule-text').fill('Count the words')
  await page.getByTestId('schedule-target').selectOption({ label: 'alpha' })
  await page.getByTestId('schedule-time').fill('18:30')
  await page.getByTestId('schedule-time').press('Enter')
  await expect(page.getByTestId('schedule-form')).toHaveCount(0)
  await expect(list(page)).toContainText('Count the words')
  await expect(list(page)).toBeFocused()
})

test('a paused schedule deleted with the keyboard leaves the keyboard in the list', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await seed(page, { text: 'Count the words', paused: true })
  await openList(page)
  await row(page, id).press('Enter')
  await tabTo(page, `schedule-delete-${id}`)
  await page.keyboard.press('Enter')
  await tabTo(page, `schedule-confirm-${id}-yes`)
  await page.keyboard.press('Enter')
  await expect(row(page, id)).toHaveCount(0)
  await expect(page.getByTestId('schedules-empty')).toBeVisible()
  expect(await list(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
})

const holdSaves = (page: Page) =>
  page.evaluate(() => {
    const w = window as any
    const save = w.__mock.schedules.save
    w.__saves = []
    w.__mock.schedules.save = (wanted: unknown) => new Promise((done, failed) => w.__saves.push({ go: () => save(wanted).then(done), fail: (why: string) => failed(new Error(why)) }))
  })
const saves = (page: Page) => page.evaluate(() => (window as any).__saves.length as number)

test('a save on its way belongs to the form: closed and opened again it is still saving, takes no second press and no typing', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await holdSaves(page)
  await openList(page)
  await page.getByTestId('schedule-new').click()
  await page.getByTestId('schedule-text').fill('Count the words')
  await page.getByTestId('schedule-target').selectOption({ label: 'alpha' })
  await page.getByTestId('schedule-save').click()
  await expect(page.getByTestId('schedule-save')).toHaveText('Saving…')
  await page.getByTestId('schedule-cancel').click()
  await page.keyboard.press('Escape')
  await expect(list(page)).toHaveCount(0)
  await openList(page)
  await expect(page.getByTestId('schedule-save')).toHaveText('Saving…')
  await page.getByTestId('schedule-save').press('Enter')
  await page.getByTestId('schedule-text').press('x')
  await expect(page.getByTestId('schedule-text')).toHaveValue('Count the words')
  expect(await saves(page)).toBe(1)
  await page.evaluate(() => (window as any).__saves[0].go())
  await expect(page.getByTestId('schedule-form')).toHaveCount(0)
  await expect(count(page)).toHaveText('1')
})

test('a save that fails after the list was closed is said, and the form still has the words', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await holdSaves(page)
  await openList(page)
  await page.getByTestId('schedule-new').click()
  await page.getByTestId('schedule-text').fill('Count the words')
  await page.getByTestId('schedule-target').selectOption({ label: 'alpha' })
  await page.getByTestId('schedule-save').click()
  await page.keyboard.press('Escape')
  await expect(list(page)).toHaveCount(0)
  await page.evaluate(() => (window as any).__saves[0].fail('The computer went away.'))
  await expect(page.getByTestId('toast')).toContainText('Could not save the schedule: The computer went away.')
  await openList(page)
  await expect(page.getByTestId('schedule-error')).toContainText('The computer went away.')
  await expect(page.getByTestId('schedule-text')).toHaveValue('Count the words')
})

test('a schedule changed elsewhere while its form is open keeps that change', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const project = await page.evaluate(() => Object.keys((window as any).__store.getState().projects)[0])
  const as = { text: 'Count the words', to: { kind: 'new', sessionId: null, projectId: project, name: null } }
  const id = await seed(page, as)
  await openList(page)
  await row(page, id).click()
  await page.getByTestId(`schedule-edit-${id}`).click()
  await page.getByTestId('schedule-text').fill('Count the pages')
  await seed(page, { ...as, id, every: '30 18 * * 1-5' })
  await expect(page.getByTestId('schedule-time')).toHaveValue('18:30')
  await page.getByTestId('schedule-save').click()
  await expect.poll(async () => (await kept(page, id))!).toMatchObject({ text: 'Count the pages', every: '30 18 * * 1-5' })
})

test('a run on its way takes no second press, in the same list or one opened again', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await seed(page, { text: 'Count the words' })
  await page.evaluate(() => {
    const w = window as any
    w.__runs = []
    w.__mock.schedules.act = () => new Promise((done) => w.__runs.push(done))
  })
  await openList(page)
  await row(page, id).click()
  const run = page.getByTestId(`schedule-run-${id}`)
  await run.press('Enter')
  await run.press('Enter')
  await page.keyboard.press('Escape')
  await expect(list(page)).toHaveCount(0)
  await openList(page)
  await row(page, id).click()
  await expect(run).toHaveAttribute('aria-disabled', 'true')
  await run.press('Enter')
  expect(await page.evaluate(() => (window as any).__runs.length)).toBe(1)
  await page.evaluate(() => (window as any).__runs[0]({ ok: true }))
  await expect(run).not.toHaveAttribute('aria-disabled')
})

test('a schedule an agent made to the person keeps its target through an edit', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const to = { kind: 'person', sessionId: null, projectId: null, name: null }
  const id = await seed(page, { text: 'Count the words', to })
  await openList(page)
  await expect(row(page, id)).toContainText('You')
  await row(page, id).click()
  await page.getByTestId(`schedule-edit-${id}`).click()
  await expect(page.getByTestId('schedule-form')).toContainText('You')
  await expect(page.getByTestId('schedule-target')).toHaveCount(0)
  await page.getByTestId('schedule-text').fill('Count the pages')
  await page.getByTestId('schedule-save').click()
  await expect.poll(async () => (await kept(page, id))!).toMatchObject({ text: 'Count the pages', every: '0 9 * * *', to })
})

test('pause takes it out of the count and off the clock, resume brings it back, and the button keeps the keyboard', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await seed(page, { text: 'Count the words' })
  await openList(page)
  await row(page, id).click()
  await page.getByTestId(`schedule-pause-${id}`).focus()
  await page.keyboard.press('Enter')
  await expect(row(page, id)).toContainText('Paused')
  await expect(count(page)).toHaveText('0')
  await expect(page.getByTestId(`schedule-resume-${id}`)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row(page, id)).not.toContainText('Paused')
  await expect(count(page)).toHaveText('1')
  await page.getByTestId(`schedule-run-${id}`).click()
  await expect(page.getByTestId(`schedule-details-${id}`)).toContainText('Sent')
})

test('a repeat the form cannot express stands in it in the words of the host, and stays until the person picks another', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const project = await page.evaluate(() => Object.keys((window as any).__store.getState().projects)[0])
  const every = '*/20 8-18 * * 1-5'
  const id = await seed(page, { text: 'Look at the build', every, words: 'Every 20 minutes', to: { kind: 'new', sessionId: null, projectId: project, name: null } })
  await openList(page)
  const edit = async () => {
    await row(page, id).click()
    await page.getByTestId(`schedule-edit-${id}`).click()
  }
  await edit()
  await expect(page.getByTestId('schedule-repeat').locator('option:checked')).toHaveText('Every 20 minutes')
  await expect(page.getByTestId('schedule-time')).toHaveCount(0)
  await page.getByTestId('schedule-text').fill('Look at the build and the log')
  await page.getByTestId('schedule-save').click()
  await expect(row(page, id)).toContainText('Look at the build and the log')
  await expect(row(page, id)).toContainText('Every 20 minutes')
  expect((await kept(page, id))!.every).toBe(every)
  await edit()
  await page.getByTestId('schedule-repeat').selectOption('weekdays')
  await page.getByTestId('schedule-time').fill('07:15')
  await page.getByTestId('schedule-save').click()
  await expect.poll(async () => (await kept(page, id))!.every).toBe('15 7 * * 1-5')
})

test('what the host refuses stands in the form, with everything typed', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await openList(page)
  await page.getByTestId('schedule-new').click()
  await page.evaluate(() => {
    ;(window as any).__mock.schedules.save = async () => {
      throw new Error('That time has passed.')
    }
  })
  await page.getByTestId('schedule-text').fill('Count the words')
  await page.getByTestId('schedule-target').selectOption({ label: 'alpha' })
  await page.getByTestId('schedule-save').click()
  await expect(page.getByTestId('schedule-error')).toHaveText('Could not save the schedule: That time has passed.')
  await expect(page.getByTestId('schedule-text')).toHaveValue('Count the words')
  await expect(page.getByTestId('schedule-save')).toBeEnabled()
})

test('an agent’s own timer stands in the list with no time and nothing to press', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const session = await newSession(page, 'alpha')
  await page.evaluate((id) => (window as any).__mock.emit({ type: 'background_tasks', sessionId: id, live: [{ id: 'w', kind: 'other', description: 'Scheduled prompt, every 1 hour', timer: true, stoppable: false, status: 'running' }] }), session)
  await expect(count(page)).toHaveText('1')
  await openList(page)
  const timer = `${session}/w`
  await row(page, timer).click()
  await expect(page.getByTestId(`schedule-details-${timer}`)).toContainText('only it can change it')
  await expect(page.getByTestId(`schedule-details-${timer}`).getByRole('button')).toHaveCount(0)
})

test('the palette opens it, and it and the Inbox take each other’s place', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const byPalette = async () => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByTestId('palette-input').fill('schedules')
    await page.keyboard.press('Enter')
    await expect(list(page)).toBeFocused()
  }
  await byPalette()
  await page.keyboard.press('ControlOrMeta+i')
  await expect(page.getByTestId('inbox')).toBeVisible()
  await expect(list(page)).toHaveCount(0)
  expect(await store(page)).toMatchObject({ inboxOpen: true, schedulesOpen: false })
  await byPalette()
  await expect(page.getByTestId('inbox')).toHaveCount(0)
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toBeVisible()
  await expect(list(page)).toHaveCount(0)
})

for (const width of [900, 1000, 1280])
  test(`the clock leaves the wide Inbox its whole width inside a window of ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await setup(page, ['/tmp/alpha'])
    await page.evaluate(() => (window as any).__mock.seedMail({ from: { address: 's1', kind: 'session', sessionId: 's1', name: 'Parser', state: null }, body: 'Which branch?' }))
    await page.getByTestId('counter').click()
    const inbox = page.getByTestId('inbox')
    await expect(inbox).toHaveAttribute('data-layout', 'wide')
    await expect.poll(() => inbox.evaluate((el) => el.getAnimations().length)).toBe(0)
    const box = (await inbox.boundingBox())!
    expect(box.width).toBeCloseTo(880, 0)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
  })

for (const reduced of [false, true])
  test(`the list and a row ${reduced ? 'only fade with reduced motion' : 'are animated'}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await setup(page, ['/tmp/alpha'])
    const id = await seed(page, { text: 'Count the words' })
    await page.evaluate(() => {
      const moved: string[] = ((window as any).__moved = [])
      const note = (e: Event) => {
        const el = e.target as HTMLElement
        if (!el.closest('[data-testid="schedules"]')) return
        for (const a of el.getAnimations()) {
          const frames = (a.effect as KeyframeEffect).getKeyframes()
          moved.push(frames.some((f) => 'transform' in f || 'translate' in f || 'gridTemplateRows' in f || 'height' in f) ? 'moves' : 'fades')
        }
      }
      document.addEventListener('animationstart', note, true)
      document.addEventListener('transitionrun', note, true)
    })
    const seen = () => page.evaluate(() => (window as any).__moved.splice(0) as string[])
    await openList(page)
    await expect.poll(seen).toContain(reduced ? 'fades' : 'moves')
    await row(page, id).click()
    await page.getByTestId(`schedule-delete-${id}`).click()
    await page.getByTestId(`schedule-confirm-${id}-yes`).click()
    await expect(row(page, id)).toHaveCount(0)
    const rest = await seen()
    expect(rest.length).toBeGreaterThan(0)
    if (reduced) expect(rest).not.toContain('moves')
    else expect(rest).toContain('moves')
  })
