import { execSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'

const engine = process.env.E2E_BROWSER === 'chromium' ? 'chromium' : 'webkit'
test.use({ browserName: engine })
test.describe.configure({ mode: 'serial' })

test.beforeEach(() => {
  test.skip(!process.env.PERF, 'Only when PERF=1 — `pnpm perf`')
})

function browserPids(): number[] {
  const out = execSync('ps -Ao pid,command').toString()
  return out
    .split('\n')
    .filter((l) => l.includes('ms-playwright') && (engine === 'webkit' ? /[Ww]eb[Kk]it|Playwright/ : /[Cc]hrom(?:e|ium)/).test(l))
    .map((l) => Number(l.trim().split(/\s+/)[0]))
    .filter((n) => Number.isFinite(n))
}

function cpuOver(seconds: number, pids: number[]): number {
  const out = execSync(`top -l ${seconds + 1} -s 1 -stats pid,cpu,command`, {
    maxBuffer: 32 * 1024 * 1024,
  }).toString()
  const blocks = out.split(/Processes:/).slice(2)
  const wanted = new Set(pids)
  let total = 0
  for (const block of blocks) {
    for (const line of block.split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(\d+(?:\.\d+)?)/)
      if (m && wanted.has(Number(m[1]))) total += Number(m[2])
    }
  }
  return blocks.length ? total / blocks.length : 0
}

type Sample = { commits: number; perSec: number; animations: number; cpu: number }

async function measure(page: Page, seconds: number): Promise<Sample> {
  const pids = browserPids()
  await page.evaluate(() => {
    ;(window as never as { __commits: number }).__commits = 0
  })
  const cpu = cpuOver(seconds, pids)
  const { commits, animations } = await page.evaluate(() => ({
    commits: (window as never as { __commits: number }).__commits,
    animations: document.getAnimations().length,
  }))
  return { commits, perSec: Math.round((commits / seconds) * 10) / 10, animations, cpu: Math.round(cpu * 10) / 10 }
}

const show = (label: string, s: Sample) =>
  console.log(
    `${label.padEnd(34)} commits=${String(s.commits).padStart(4)} (${String(s.perSec).padStart(5)}/s)  anims=${String(s.animations).padStart(2)}  cpu=${String(s.cpu).padStart(6)}%`,
  )

async function boot(page: Page, count: number): Promise<string[]> {
  await page.addInitScript(() => {
    const w = window as never as { __commits: number; __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
    w.__commits = 0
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
      onCommitFiberRoot: () => {
        w.__commits += 1
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      setStrictMode: () => {},
    }
  })

  await setup(page, { projects: ['/tmp/alpha'] })

  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    await startSession(page, 'alpha')
    await expect(page.getByTestId('new-session-dialog')).toBeHidden()
    await page.getByTestId('prompt-input').fill(`session ${i}`)
    await page.getByTestId('prompt-input').press('Enter')
    ids.push(await page.evaluate(() => (window as never as { __store: any }).__store.getState().focusedSessionId))
  }
  return ids
}

async function setStates(page: Page, ids: string[], state: 'idle' | 'working') {
  await page.evaluate(
    ({ list, s }: { list: string[]; s: string }) => {
      const mock = (window as never as { __mock: any }).__mock
      for (const id of list) mock.emit({ type: 'state_change', sessionId: id, state: s })
    },
    { list: ids, s: state },
  )
}

test('how much does the app spend while sitting idle', async ({ page }) => {
  test.setTimeout(120000)
  const ids = await boot(page, 4)

  await setStates(page, ids, 'idle')
  await page.waitForTimeout(500)
  show('Focus view · all 4 idle', await measure(page, 8))

  await setStates(page, ids, 'working')
  await page.waitForTimeout(500)
  show('Focus view · all 4 working', await measure(page, 8))

  await page.evaluate((l: string[]) => (window as never as { __store: any }).__store.getState().setGridPanels(l.map((sessionId: string) => ({ kind: 'session', sessionId }))), ids)
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId(`grid-panel-${ids[3]}`)).toBeVisible()
  await page.waitForTimeout(500)
  show('Grid, 4 panels · all 4 working', await measure(page, 8))

  await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important }' })
  await page.waitForTimeout(500)
  show('Grid, 4 panels · working · animations off', await measure(page, 8))

  await setStates(page, ids, 'idle')
  await page.waitForTimeout(500)
  show('Grid, 4 panels · all 4 idle', await measure(page, 8))
})
