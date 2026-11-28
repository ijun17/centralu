/**
 * `pnpm drift:opencode-usage`: red when the installed OpenCode binary no longer carries what reading its providers' limits
 * depends on (`adapters/opencode/usage-contract.ts`, #2462). No sign-in, no request. `--read` also reads each provider once.
 */
import { readFileSync } from 'node:fs'
import { readChatGptLimits, WHAM } from '../packages/agent-host/src/adapters/opencode/chatgpt-limits.js'
import type { ProviderLimits } from '../packages/agent-host/src/adapters/opencode/provider.js'
import { COPILOT_USER, readCopilotLimits } from '../packages/agent-host/src/adapters/opencode/copilot-limits.js'
import { findOpenCode } from '../packages/agent-host/src/adapters/opencode/install.js'
import { redactAnswer } from '../packages/agent-host/src/adapters/opencode/redact-answer.js'
import { readOpenCodeSignIns } from '../packages/agent-host/src/adapters/opencode/sign-ins.js'
import { missingFromBinary, OPENCODE_AUTH_FILE } from '../packages/agent-host/src/adapters/opencode/usage-contract.js'
import { LimitsFailure } from '../packages/agent-host/src/adapters/token-limits/failure.js'
import { xdgDataFile } from '../packages/agent-host/src/os.js'
import { realOs } from '../packages/agent-host/src/os/real.js'

const install = findOpenCode()
if (!install) {
  console.error('OpenCode is not installed on this machine (npm i -g opencode-ai)')
  process.exit(1)
}
// The npm package's bin is the native binary itself (its postinstall puts it there), its bundled code stored as text in it
const binary = install.args[0] ?? install.command
const missing = missingFromBinary(readFileSync(binary).toString('latin1'))
if (missing.length > 0) {
  console.error(`${binary} no longer carries what OpenCode's provider limits read depends on:\n${missing.map((m) => `  ${m}`).join('\n')}`)
  process.exit(1)
}
console.log(`${binary}: every pattern of the OpenCode usage contract is in it`)

if (process.argv.includes('--read')) await readOnce()

/**
 * Reads each provider once through the product's own path, the sign-ins reader and each provider's reader, and prints the
 * status and the answer redacted (`redactAnswer`), for a reviewer with a signed-in OpenCode to record the fixtures from
 */
async function readOnce(): Promise<void> {
  const signIns = await readOpenCodeSignIns(xdgDataFile(OPENCODE_AUTH_FILE), (path) => realOs().files.promises.readFile(path, 'utf8'))
  const { openai, githubCopilot } = signIns
  const copilot = githubCopilot && !('enterprise' in githubCopilot) ? githubCopilot : null
  const providers = [
    { name: 'ChatGPT (openai)', schema: WHAM, read: openai && ((f: typeof fetch) => readChatGptLimits(Date.now(), openai, f)) },
    { name: 'GitHub Copilot (github-copilot)', schema: COPILOT_USER, read: copilot && ((f: typeof fetch) => readCopilotLimits(Date.now(), copilot, f)) },
  ]
  for (const p of providers) {
    if (!p.read) {
      const enterprise = p.schema === COPILOT_USER && githubCopilot && 'enterprise' in githubCopilot
      console.log(`\n${p.name}: ${enterprise ? 'a GitHub Enterprise sign-in, never sent to github.com' : "no sign-in in OpenCode's file"}, not read`)
      continue
    }
    const seen: { status?: number; body?: string } = {}
    const recording: typeof fetch = async (input, init) => {
      const res = await fetch(input, init)
      seen.status = res.status
      seen.body = await res.clone().text()
      return res
    }
    let read: ProviderLimits | string
    try {
      read = await p.read(recording)
    } catch (e) {
      // A failure's detail is fixed words and a status; anything else is named only, as its text could quote the answer
      read = e instanceof LimitsFailure ? `failed: ${e.kind} (${e.detail})` : `failed: ${e instanceof Error ? e.name : 'unknown'}`
    }
    console.log(`\n${p.name}: ${seen.status === undefined ? 'nothing asked' : `HTTP ${seen.status}`}`)
    if (seen.body !== undefined) console.log(printed(seen.body, p.schema))
    console.log('read as:', typeof read === 'string' ? read : JSON.stringify(read))
  }
}

function printed(body: string, schema: typeof WHAM | typeof COPILOT_USER): string {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return `<not JSON, ${body.length} characters>`
  }
  return JSON.stringify(redactAnswer(value, schema), null, 2)
}
