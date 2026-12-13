import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { missingFields, missingFromSchema } from '../packages/agent-host/src/adapters/acp/schema-contract.js'
import { execTool } from '../packages/agent-host/src/tool-run.js'

const SCHEMA = 'schema/v1/schema.unstable.json'

const dir = mkdtempSync(join(tmpdir(), 'acp-schema-'))
try {
  await execTool('npm', ['install', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', '@agentclientprotocol/sdk@latest'], { timeoutMs: 300_000, maxBuffer: 64 * 1024 * 1024 })
  const root = join(dir, 'node_modules', '@agentclientprotocol', 'sdk')
  const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version
  const text = readFileSync(join(root, SCHEMA), 'utf8')
  const missing = [...missingFromSchema(text), ...missingFields(JSON.parse(text))]
  if (missing.length > 0) {
    console.error(`@agentclientprotocol/sdk ${version}: ${SCHEMA} no longer carries what the ACP adapter depends on:\n${missing.map((m) => `  ${m}`).join('\n')}`)
    process.exitCode = 1
  } else {
    console.log(`@agentclientprotocol/sdk ${version}: ${SCHEMA} carries every method, update kind and field of the ACP adapter`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
