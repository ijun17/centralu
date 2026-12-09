import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { toolRefusal } from './answer.js'
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'

/** The forms `since` takes, as the refusal and help name them */
export const SINCE_FORMS = '"30m", "2h", "3d" or a date (2026-12-01)'

/** `since` as find takes it, in every tool: "30m", "2h", "3d" or a date; undefined when blank, null when it is none of these */
export function sinceOf(text: string | undefined, now: number): number | undefined | null {
  if (!text?.trim()) return undefined
  const m = /^\s*(\d+)\s*([mhd])\s*$/i.exec(text)
  const unit = m?.[2]?.toLowerCase()
  if (m) return now - Number(m[1]) * (unit === 'd' ? DAY_MS : unit === 'h' ? HOUR_MS : MINUTE_MS)
  const t = Date.parse(text.trim())
  return Number.isNaN(t) ? null : t
}

/** The one refusal of a `since` that is not a time */
export function sinceRefused(what: string, text: string): ToolOutput {
  return toolRefusal(what, `since ${trustedJsonText(text)} is not a time.`, `give ${SINCE_FORMS}.`)
}
