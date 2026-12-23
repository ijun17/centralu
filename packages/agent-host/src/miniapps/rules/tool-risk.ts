
export const RISK_META_KEY = 'centralu/risk'
export const ASK_WHEN_META_KEY = 'centralu/askWhen'
export const ASK_UNLESS_META_KEY = 'centralu/askUnless'

export type ToolRisk = 'local' | 'routine'

export type RiskTool = {
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | undefined
  _meta?: Record<string, unknown> | undefined
}

export function declaredRisk(tool: RiskTool): ToolRisk | null {
  const risk = tool._meta?.[RISK_META_KEY]
  if (risk !== 'local' && risk !== 'routine') return null
  if (tool.annotations?.readOnlyHint === true) return null
  if (risk === 'local' && tool.annotations?.destructiveHint !== false) return null
  return risk
}

function namedArguments(tool: RiskTool, key: string): Record<string, unknown> | null {
  const v = tool._meta?.[key]
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const named = Object.fromEntries(Object.entries(v))
  if (Object.keys(named).length === 0) return null
  return Object.values(named).every((x) => typeof x === 'boolean' || typeof x === 'string' || typeof x === 'number') ? named : null
}

export const askWhen = (tool: RiskTool): Record<string, unknown> | null => namedArguments(tool, ASK_WHEN_META_KEY)

export const askUnless = (tool: RiskTool): Record<string, unknown> | null => namedArguments(tool, ASK_UNLESS_META_KEY)

const ANY_VALUE = '*'

const matches = (given: unknown, named: unknown): boolean => (named === ANY_VALUE ? given !== undefined && given !== null && given !== '' : given === named)

export type RiskScope = {
  own: boolean
  args: Record<string, unknown>
}

export function runsUnasked(tool: RiskTool, scope: RiskScope): boolean {
  const risk = declaredRisk(tool)
  if (risk === 'local') return true
  if (risk !== 'routine' || !scope.own) return false
  const when = askWhen(tool)
  const unless = askUnless(tool)
  if (!when && tool._meta?.[ASK_WHEN_META_KEY] !== undefined) return false
  if (!unless && tool._meta?.[ASK_UNLESS_META_KEY] !== undefined) return false
  if (!when && !unless) return true
  const args = scope.args
  if (when && Object.entries(when).some(([k, v]) => matches(args[k], v))) return false
  return !unless || Object.entries(unless).some(([k, v]) => matches(args[k], v))
}

