/**
 * `pnpm drift:opencode-usage`: red when the installed OpenCode binary no longer carries what reading its providers' limits
 * depends on (`adapters/opencode/usage-contract.ts`, #2462). No sign-in, no request.
 */
import { readFileSync } from 'node:fs'
import { findOpenCode } from '../packages/agent-host/src/adapters/opencode/install.js'
import { missingFromBinary } from '../packages/agent-host/src/adapters/opencode/usage-contract.js'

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
