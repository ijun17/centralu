import { appIdProblemText, newAppIdProblem, serverNameProblem } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../adapters/contract/tool-contract.js'

function mcpServerNameError(name: string): string | null {
  switch (serverNameProblem(name)) {
    case 'reserved':
      return `A name starting with "${CENTRALU_MCP_NAME}" is the name this add-on uses — suggest a different name`
    case 'shape':
      return 'A name must be lowercase letters, digits, and hyphens, 32 characters or fewer (underscores cannot be used — they separate parts of a tool name)'
    case null:
      return null
  }
}

export function proposedMcpServerNameError(name: string): string | null {
  const base = mcpServerNameError(name)
  if (base) return base
  const problem = newAppIdProblem(name)
  return problem === 'server-prefix' || problem === 'builtin' ? appIdProblemText(name, problem) : null
}

export { runsUnasked, type RiskTool } from './external/tool-risk.js'
