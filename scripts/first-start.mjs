import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const LIMIT_MS = 60_000
const DEBUG_PORT = 9333
const exe = process.argv[2]
const data = join(mkdtempSync(join(tmpdir(), 'cc-first-start-')), 'data')

const began = Date.now()
const left = () => Math.max(1, began + LIMIT_MS - Date.now())
const app = spawn(exe, [], { env: { ...process.env, CC_DATA_DIR: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` }, stdio: 'inherit' })
const ended = new Promise((_, reject) => {
  app.once('error', reject)
  app.once('exit', (code) => reject(new Error(`the app ended with exit code ${code}`)))
})

async function openWindow() {
  for (;;) {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG_PORT}`).catch((e) => e)
    const page = browser.contexts?.()[0]?.pages()[0]
    if (page) return page
    if (left() === 1) throw browser instanceof Error ? browser : new Error('the app opened no window')
    await wait(250)
  }
}

async function firstScreen() {
  const page = await openWindow()
  const connected = page.getByTestId('sidebar').getByText('No projects yet.')
  const failed = page.getByRole('button', { name: 'Retry' })
  await connected.or(failed).first().waitFor({ timeout: left() })
  if (await failed.isVisible()) throw new Error(await page.innerText('body'))
}

const fault = await Promise.race([firstScreen(), ended]).then(
  () => null,
  (e) => e.message,
)
app.removeAllListeners('exit').kill()

if (fault) console.log(`::error::a first start with an empty data folder fails: ${fault.replaceAll('\n', ' ')}`)
else console.log(`a first start with an empty data folder connects after ${Date.now() - began} ms`)
process.exit(fault ? 1 : 0)
