import { chromium, webkit, type BrowserType, type FullConfig } from '@playwright/test'
import { assertBrowserSandbox } from './browser-sandbox.js'

export default async function warmEngine(
  config: FullConfig,
  engines: Record<'chromium' | 'webkit', Pick<BrowserType, 'launch'>> = { chromium, webkit },
  runtime: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv } = { platform: process.platform, env: process.env },
): Promise<void> {
  const use = config.projects[0]?.use ?? {}
  const name = use.browserName === 'webkit' ? 'webkit' : 'chromium'
  assertBrowserSandbox(config.metadata?.e2eBrowser ?? name, runtime.platform, runtime.env)
  assertBrowserSandbox(name, runtime.platform, runtime.env)
  const browser = await engines[name].launch()
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    if (use.baseURL) await page.goto(new URL('/?mock=1', use.baseURL).href)
    await context.close()
  } finally {
    await browser.close()
  }
}
