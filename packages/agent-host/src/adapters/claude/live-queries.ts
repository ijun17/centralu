import type { ModelQuery } from './models.js'
import type { UsageQuery } from './usage.js'

export const liveQueries = new Set<UsageQuery & ModelQuery>()
export const probeIds = new Set<string>()
export const querySessions = new WeakMap<object, string>()
