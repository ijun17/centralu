import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Schedule } from '@cc/protocol'
import { plantReadingApp, READING_APP } from './fixtures/reading-app.js'
import { RECOVERY_RELAY_PORT, Relay, freePort, hostCall, seedSession, startHost, withStore, workspace, type RealHost } from './fixtures/real-host.js'

const PROJECT = 'p-plan'
const SESSION = 's-plan'

test('a schedule made in the window is kept by the host, and a change of its words leaves its repeat and target alone, and archiving its session says that it ends (#3607)', async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'plan', trusted: true })
    seedSession(store, PROJECT, SESSION, 'alpha')
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  let host!: RealHost
  const kept = async () => ((await hostCall(port, 'schedules.list', {})).result as { schedules: Schedule[] }).schedules
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await page.getByTestId('clock').click()
    await expect(page.getByTestId('schedules-empty')).toBeVisible()

    await page.getByTestId('schedule-new').click()
    await page.getByTestId('schedule-text').fill('Count the words')
    await page.getByTestId('schedule-to-session').click()
    await page.getByTestId('schedule-target').selectOption(SESSION)
    await page.getByTestId('schedule-repeat').selectOption('weekdays')
    await page.getByTestId('schedule-time').fill('18:05')
    await page.getByTestId('schedule-save').click()
    await expect(page.getByTestId('schedules-list')).toContainText('Weekdays at 18:05 · alpha')
    await expect(page.getByTestId('clock-count')).toHaveText('1')
    const [made] = await kept()
    expect(made).toMatchObject({ text: 'Count the words', every: '5 18 * * 1-5', to: { kind: 'session', sessionId: SESSION }, by: { kind: 'person' } })
    const id = made!.id

    const odd = '*/20 8-18 * * 1-5'
    const oddWords = 'Every 20 minutes from 08:00 to 18:59, weekdays'
    await hostCall(port, 'schedules.save', { id, text: 'Count the words', every: odd })
    await expect(page.getByTestId(`schedule-${id}`)).toContainText(oddWords)
    await page.getByTestId(`schedule-${id}`).click()
    await page.getByTestId(`schedule-edit-${id}`).click()
    await expect(page.getByTestId('schedule-repeat').locator('option:checked')).toHaveText(oddWords)
    await page.getByTestId('schedule-text').fill('Count the pages')
    await page.getByTestId('schedule-save').click()
    await expect(page.getByTestId(`schedule-${id}`)).toContainText('Count the pages')
    expect(await kept()).toMatchObject([{ id, text: 'Count the pages', every: odd, to: { kind: 'session', sessionId: SESSION } }])

    await page.getByTestId('schedule-new').click()
    await page.getByTestId('schedule-text').fill('Too late')
    await page.getByTestId('schedule-repeat').selectOption('once')
    await page.getByTestId('schedule-date').fill('2020-01-02')
    await page.getByTestId('schedule-save').click()
    await expect(page.getByTestId('schedule-error')).toContainText('Could not save the schedule:')
    await page.getByTestId('schedule-cancel').click()

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('schedules-list')).toHaveCount(0)
    await page.getByTestId(`session-menu-${SESSION}`).click()
    await page.getByTestId(`delete-session-${SESSION}`).click()
    await expect(page.getByTestId('delete-losses')).toContainText('A schedule belongs to it ("Count the pages"); it ends.')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
    await page.getByTestId('clock').click()

    await page.getByTestId(`schedule-${id}`).click()
    await page.getByTestId(`schedule-pause-${id}`).click()
    await expect(page.getByTestId('clock-count')).toHaveText('0')
    await page.getByTestId(`schedule-delete-${id}`).click()
    await page.getByTestId(`schedule-confirm-${id}-yes`).click()
    await expect(page.getByTestId('schedules-empty')).toBeVisible()
    expect(await kept()).toEqual([])
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})

test("a mini app's tool runs on its schedule's word, a mini app turned off says why it does not, and one that is gone keeps its name (#3607)", async ({ page }) => {
  test.setTimeout(60_000)
  const ws = workspace()
  plantReadingApp(ws.project)
  withStore(ws.db, (store) => store.projects.addProject({ id: PROJECT, path: ws.project, name: 'plan', trusted: true }))
  const port = await freePort()
  const relay = new Relay(() => port)
  let host!: RealHost
  const kept = async () => ((await hostCall(port, 'schedules.list', {})).result as { schedules: Schedule[] }).schedules
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await page.getByTestId('clock').click()
    await page.getByTestId('schedule-new').click()
    await page.getByTestId('schedule-to-miniapp').click()
    await page.getByTestId('schedule-target').selectOption({ label: 'Reading list' })
    await expect(page.getByTestId('schedule-tool').locator('option')).toHaveText(['Choose a tool', 'Sort out what was read', 'Fetch new articles'])
    await page.getByTestId('schedule-tool').selectOption('sort_out')
    await page.getByTestId('schedule-save').click()
    await expect(page.getByTestId('schedules-list')).toContainText('Every day at 09:00 · Reading list in project')
    const [made] = await kept()
    expect(made).toMatchObject({ text: 'Reading list: Sort out what was read', to: { kind: 'miniapp', projectId: PROJECT, appId: READING_APP, tool: 'sort_out' } })
    const id = made!.id

    await page.getByTestId(`schedule-${id}`).click()
    await page.getByTestId(`schedule-run-${id}`).click()
    await expect(page.getByTestId(`schedule-details-${id}`).getByRole('listitem')).toHaveText([/Ran$/])

    await hostCall(port, 'miniapps.setOff', { appId: READING_APP, projectId: PROJECT, off: true })
    await page.getByTestId(`schedule-run-${id}`).click()
    await expect(page.getByTestId(`schedule-details-${id}`).getByRole('listitem').first()).toContainText('Failed. ')
    await page.getByTestId(`schedule-edit-${id}`).click()
    await expect(page.getByTestId('schedule-target').locator('option:checked')).toHaveText('Reading list')
    await expect(page.getByTestId('schedule-tool').locator('option:checked')).toHaveText('Sort out what was read')
    await page.getByTestId('schedule-time').fill('07:30')
    await page.getByTestId('schedule-save').click()
    await expect.poll(async () => (await kept())[0]).toMatchObject({ every: '30 7 * * *', to: { appId: READING_APP, tool: 'sort_out' } })

    rmSync(join(ws.project, '.centralu', 'apps', READING_APP), { recursive: true, force: true })
    await expect.poll(async () => JSON.stringify((await hostCall(port, 'miniapps.list', {})).result)).not.toContain(READING_APP)
    await page.reload()
    await page.getByTestId('clock').click()
    await expect(page.getByTestId(`schedule-${id}`)).toContainText('Reading list in project')
    await page.getByTestId(`schedule-${id}`).click()
    await page.getByTestId(`schedule-edit-${id}`).click()
    await expect(page.getByTestId('schedule-target').locator('option')).toHaveText(['Reading list'])
    await expect(page.getByTestId('schedule-tool').locator('option')).toHaveText(['Sort out what was read'])
    await expect(page.getByTestId('app-crashed')).toHaveCount(0)
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})
