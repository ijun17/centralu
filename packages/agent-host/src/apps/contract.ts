import { appIdProblemText, newAppIdProblem, serverNameProblem } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../adapters/contract/tool-contract.js'

/**
 * Whether a proposed MCP server name is safe to use (#93): a reason a person can read if it is not, or null. **Blocked where
 * the name comes in.** An approved server's name becomes a tool prefix, which is what the approval exception judges. Two
 * holes found by measurement:
 *   centralu      **completely replaced** the in-process assistant server (an approved server expands after the
 *                 built-in entry, so the same key ends up belonging to someone else)
 *   centralu__pw  the tool name became `mcp__centralu__pw__*`, which passed the prefix check and skipped canUseTool entirely
 * Excluding underscores from the character rule makes `__` impossible to form (the second hole); the reserved-word check keeps
 * the name itself from being taken (the first). It runs first, so it survives a loosened character rule.
 */
function mcpServerNameError(name: string): string | null {
  // Reserved words are checked first — the order of validation is enforced by protocol's serverNameProblem
  switch (serverNameProblem(name)) {
    case 'reserved':
      return `A name starting with "${CENTRALU_MCP_NAME}" is the name this app uses — suggest a different name`
    case 'shape':
      return 'A name must be lowercase letters, digits, and hyphens, 32 characters or fewer (underscores cannot be used — they separate parts of a tool name)'
    case null:
      return null
  }
}

/**
 * Validation for a MCP server name **as proposed** to a person: the rules above plus a ban on the `app-` prefix (M4 A-5). An
 * app's own id may start with it (`app-store` attaches as `app-app-store`, so it never collides); a proposed server may not: an
 * approved `app-notes` would land in the slot of app `notes`'s own proxy server, the adapter expands the app afterward so the
 * app wins, and the approved server silently disappears. A tool under an `app-` name can also skip approval through an app's
 * read-only annotation, so that slot must belong only to an app the runtime itself knows about.
 */
export function proposedMcpServerNameError(name: string): string | null {
  const base = mcpServerNameError(name)
  if (base) return base
  // Once approved, a server becomes the user-folder app `<name>` (M4 A-7): it can never take a reserved app id, nor an `app-` name
  const problem = newAppIdProblem(name)
  return problem === 'server-prefix' || problem === 'builtin' ? appIdProblemText(name, problem) : null
}

// What the host does with how risky an app says a write is (an app tool's approval, `tool-risk.ts`)
export { runsUnasked, type RiskTool } from './external/tool-risk.js'
