import type { HousekeepingTexts } from '../../sessions/housekeeping-flow.js'
import { PROJECT_HOUSEKEEPING_TEXTS } from './projects.js'
import { SESSION_HOUSEKEEPING_TEXTS } from './sessions.js'
import { AGENT_HOUSEKEEPING_TEXTS } from './updates.js'

/*
 * The centralu commands' answers for the flows that serve several areas (design §10): each area's module words its own commands,
 * and the host is given them whole here
 */

export const HOUSEKEEPING_TEXTS: HousekeepingTexts = { ...SESSION_HOUSEKEEPING_TEXTS, ...AGENT_HOUSEKEEPING_TEXTS, ...PROJECT_HOUSEKEEPING_TEXTS }
