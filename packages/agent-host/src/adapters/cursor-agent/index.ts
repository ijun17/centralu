import type { AdapterCapabilities, ToolDescriptor } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import type { ToolRecords } from '../folder-records.js'
import { cursorRecords } from './folder-records.js'
import { realOs } from '../../os/real.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import { CENTRALU_MCP_NAME } from '../../apps/contract.js'
import type { DetectResult } from '../contract.js'
import { findCursor } from './install.js'
import { CURSOR_SURFACE } from './surface.js'
import { cursorUsageReader } from './usage.js'
import { askDashboard } from './dashboard.js'
import { cursorPlanUsage } from './plan-usage.js'
import { cursorTokenReader } from './sign-in-token.js'
import { execText } from '../../os/exec.js'
import { cursorSignInStore } from '../../os.js'


/**
 * What Cursor through ACP can keep (docs/plans/acp-adapter.md §7). Measured on agent 2026.10.22-27dcf5f, or read in its
 * bundle where said: no `usage_update` (bundle), so no context share is shown rather than a guessed one. It writes files
 * without asking, inside the folder or outside it, whatever the client advertises (`fs.writeTextFile` included: it calls no
 * `fs/*` method and sends no `session/request_permission` for a write, measured on Windows and macOS), and asks only for
 * commands and deletes: so Safe, Normal and Edits, which ask before a change, cannot be kept, and it runs under Auto only
 * (owner to decide whether Cursor stays offered so); nothing keeps it from reading `.cursor/rules` and `AGENTS.md` (its one switch,
 * `--disable-project-configs`, leaves out only `.cursor/cli.json`, read in 2026.10.22), so trusted projects only. It takes
 * no system prompt and does not show an MCP server's instructions (scripts/probe-acp-mcp-instructions.mts), so its role
 * text and tool instructions lead the first prompt (`rolePrompt`, measured kept on a later turn, agent 2026.11.22).
 */
const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  contextUsage: 'none',
  presets: ['auto'],
  roleText: true,
  instructionChannel: 'prompt',
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'cursor-agent',
  label: 'Cursor',
  mark: '▲',
  install: "curl https://cursor.com/install -fsS | bash (Windows: irm 'https://cursor.com/install?win32=true' | iex)",
  login: 'agent login',
}

/**
 * Cursor asks about an MCP call titled `<server>-<tool>: <tool>` (measured: `centralu-recall: recall`, kind `other`, no
 * `rawInput`); its `tool_call` says only `MCP: tool`. Read by the bridge's server name, as Claude's and Codex's calls are
 */
export function centraluToolOfCall(call: { title?: string | null; kind?: string | null }): string | null {
  if (call.kind !== 'other') return null
  const m = /^([\w-]+): ([\w-]+)$/.exec(call.title ?? '')
  return m?.[2] && m[1] === `${CENTRALU_MCP_NAME}-${m[2]}` ? m[2] : null
}

/**
 * Out of quota, Cursor answers every prompt with this sentence alone and ends the turn `end_turn`: no error frame, nothing on
 * stderr (agent 2026.10.22, signed in, #1969). Read only when it is the turn's whole answer, up to case and the space round it
 */
const OUT_OF_QUOTA_ANSWER = 'upgrade your plan to continue'

function cursorRefusalIn(answer: string): string | null {
  const words = answer.trim()
  return words.toLowerCase() === OUT_OF_QUOTA_ANSWER ? words : null
}

/** `agent status` costs a Node start (~2 s), and pickers ask on every open: one answer is reused this long */
const STATUS_FOR_MS = 60_000
export function cursorProfile(): AcpProfile {
  let status: { at: number; result: DetectResult } | null = null
  const localUsage = cursorUsageReader(async (timeout) => {
    const install = findCursor()
    if (!install) throw new Error('Cursor CLI not found')
    const r = await execText(install.command, [...install.args, 'about', '--format', 'json'], { timeoutMs: timeout, env: { ...process.env, ...install.env } })
    return r.stdout
  })
  const store = cursorSignInStore('cursor')
  const listUsage = cursorPlanUsage({
    token: cursorTokenReader(store),
    ask: (method, token) => askDashboard(method, token),
    now: Date.now,
    log: (line) => console.error(line),
  })
  return {
    descriptor: DESCRIPTOR,
    capabilities: CAPABILITIES,
    rolePrompt: true,
    surface: CURSOR_SURFACE,
    async launch() {
      const install = findCursor()
      return install ? { command: install.command, args: [...install.args, 'acp'], env: install.env } : null
    },
    async installedVersion() {
      return findCursor()?.version ?? null
    },
    centraluToolOf: centraluToolOfCall,
    shape: { refusalIn: cursorRefusalIn },
    listUsage,
    localUsage,
    async detect() {
      if (status && Date.now() - status.at < STATUS_FOR_MS) return status.result
      const install = findCursor()
      let result: DetectResult
      if (!install) {
        result = { tool: DESCRIPTOR.name, installed: false, loggedIn: false, detail: 'Cursor CLI not found (install it from https://cursor.com/cli)' }
      } else {
        // Measured: "✓ Logged in as <account>" or "Not logged in". The account is not repeated on screen
        const out = await execText(install.command, [...install.args, 'status'], { timeoutMs: 20_000, env: { ...process.env, ...install.env } })
          .then((r) => r.stdout, (e: { stdout?: string }) => e.stdout ?? '')
        const loggedIn = /\bLogged in\b/.test(out) && !/Not logged in/i.test(out)
        result = { tool: DESCRIPTOR.name, installed: true, loggedIn, detail: loggedIn ? `agent ${install.version}` : `agent ${install.version} · login required` }
      }
      status = { at: Date.now(), result }
      return result
    },
  }
}

/** Cursor CLI through the generic ACP adapter (docs/plans/acp-adapter.md) */
export class CursorAgentAdapter extends AcpAdapter {
  readonly tool = 'cursor-agent'

  constructor() {
    super(cursorProfile())
  }

  folderRecords(): ToolRecords {
    const os = realOs()
    return cursorRecords(os, os.env.home)
  }
}
