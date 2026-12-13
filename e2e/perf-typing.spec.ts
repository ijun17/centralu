import { expect, test, type Page } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'

test.use({ browserName: process.env.E2E_BROWSER === 'chromium' ? 'chromium' : 'webkit' })
test.describe.configure({ mode: 'serial' })

test.beforeEach(() => {
  test.skip(!process.env.PERF, 'Only when PERF=1')
})

type Sample = { p50: number; p95: number; max: number; commits: number; keys: number }

const show = (label: string, s: Sample) =>
  console.log(
    `${label.padEnd(30)} p50=${s.p50.toFixed(2)}ms  p95=${s.p95.toFixed(2)}ms  max=${s.max.toFixed(2)}ms  commits/key=${(s.commits / s.keys).toFixed(1)}`,
  )

async function boot(page: Page): Promise<string> {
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

  await startSession(page, 'alpha')
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await page.getByTestId('prompt-input').fill('start')
  await page.getByTestId('prompt-input').press('Enter')
  return page.evaluate(() => (window as never as { __store: any }).__store.getState().focusedSessionId)
}

async function fill(page: Page, id: string, turns: number) {
  await page.evaluate(
    ({ id, turns }: { id: string; turns: number }) => {
      const m = (window as never as { __mock: any }).__mock
      const body = Array.from(
        { length: 12 },
        (_, k) =>
          `Paragraph ${k}. A fairly long line mixing \`inline code\` and a [link](https://example.com). A real reply runs about this long.`,
      ).join('\n\n')
      const code = Array.from({ length: 20 }, (_, k) => `  const value${k} = compute(${k}, options)`).join(
        '\n',
      )
      for (let i = 0; i < turns; i++) {
        m.emit({
          type: 'message_delta',
          sessionId: id,
          role: 'assistant',
          text: `## Turn ${i}\n\n${body}\n\n- item 1\n- item 2\n- item 3\n\n\`\`\`ts\nfunction turn${i}() {\n${code}\n}\n\`\`\`\n`,
        })
        m.emit({ type: 'turn_complete', sessionId: id })
      }
    },
    { id, turns },
  )
  await page.waitForTimeout(300)
}

async function typeAndMeasure(page: Page, keys: number): Promise<Sample> {
  await page.getByTestId('prompt-input').click()
  return page.evaluate(async (keys: number) => {
    const w = window as never as { __commits: number }
    const el = document.querySelector('[data-testid="prompt-input"]') as HTMLTextAreaElement
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    const times: number[] = []
    w.__commits = 0
    for (let i = 0; i < keys; i++) {
      const t0 = performance.now()
      setter.call(el, el.value + 'a')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      times.push(performance.now() - t0)
      await new Promise<void>((r) => requestAnimationFrame(() => r()))
    }
    times.sort((a, b) => a - b)
    const at = (q: number) => times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0
    return { p50: at(0.5), p95: at(0.95), max: times[times.length - 1] ?? 0, commits: w.__commits, keys }
  }, keys)
}

async function stream(page: Page, id: string, on: boolean) {
  await page.evaluate(
    ({ id, on }: { id: string; on: boolean }) => {
      const w = window as never as { __streamTimer?: number; __mock: any }
      if (!on) {
        clearInterval(w.__streamTimer)
        w.__streamTimer = undefined
        return
      }
      w.__mock.emit({ type: 'state_change', sessionId: id, state: 'working' })
      w.__streamTimer = setInterval(() => {
        w.__mock.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'a streaming reply chunk. ' })
      }, 30) as never as number
    },
    { id, on },
  )
}

test('what does typing one character cost', async ({ page }) => {
  test.setTimeout(180000)
  const id = await boot(page)

  show('conversation, 0 turns', await typeAndMeasure(page, 40))

  await fill(page, id, 50)
  show('conversation, 50 turns', await typeAndMeasure(page, 40))

  await fill(page, id, 150)
  show('conversation, 200 turns', await typeAndMeasure(page, 40))

  await fill(page, id, 200)
  show('conversation, 400 turns', await typeAndMeasure(page, 40))

  await stream(page, id, true)
  await page.waitForTimeout(500)
  show('conversation, 400 turns · reply streaming', await typeAndMeasure(page, 40))
  await stream(page, id, false)
})
