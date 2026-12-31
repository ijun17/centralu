import { canStart, type ToolName, type ToolStatus } from '@cc/protocol/client'

export function usableChoice(tools: readonly ToolStatus[], ...wanted: (ToolName | null | undefined)[]): ToolName | null {
  const usable = tools.filter(canStart).map((t) => t.name)
  const [first, second] = usable
  return wanted.find((t) => !!t && usable.includes(t)) ?? (first && !second ? first : null)
}
