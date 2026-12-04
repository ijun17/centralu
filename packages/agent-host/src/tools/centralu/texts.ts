import type { HousekeepingTexts } from '../../sessions/housekeeping-flow.js'
import type { TrustTexts } from '../../sessions/trust-flow.js'
import { cardWithdrawn, removedWhileCardStood } from '../../sessions/tool-answers.js'
import type { AppUpkeepTexts } from '../../sessions/app-upkeep-flow.js'
import { APP_TRUST_TEXTS, APP_UPKEEP_TEXTS } from './apps.js'
import type { PreferencesTexts } from '../../sessions/preferences-flow.js'
import { PREFERENCES_TEXTS } from './preferences.js'
import { LIMIT_TRUST_TEXTS } from './limits.js'
import { PROJECT_HOUSEKEEPING_TEXTS, PROJECT_TRUST_TEXTS } from './projects.js'
import { SESSION_HOUSEKEEPING_TEXTS } from './sessions.js'
import { AGENT_HOUSEKEEPING_TEXTS } from './updates.js'

/*
 * The centralu commands' answers for the flows that serve several areas (design §10): each area's module words its own commands,
 * and the host is given them whole here
 */

export const HOUSEKEEPING_TEXTS: HousekeepingTexts = { ...SESSION_HOUSEKEEPING_TEXTS, ...AGENT_HOUSEKEEPING_TEXTS, ...PROJECT_HOUSEKEEPING_TEXTS }

/** What every card-asking flow answers when the person denies its card or it is withdrawn */
const CARD_ANSWERS = {
  noWindow: 'This host has no window calls to make.',
  denied: (notDone: string) => `The person did not approve it, so nothing was ${notDone}. Do not ask again unless they tell you to.`,
  withdrawn: (notDone: string) => cardWithdrawn(notDone),
}

export const TRUST_TEXTS: TrustTexts = {
  ...CARD_ANSWERS,
  removedWhileCard: (label, notDone) => removedWhileCardStood(label, notDone),
  ...PROJECT_TRUST_TEXTS,
  ...APP_TRUST_TEXTS,
  ...LIMIT_TRUST_TEXTS,
}

export const APP_UPKEEP_ALL_TEXTS: AppUpkeepTexts = { noWindow: CARD_ANSWERS.noWindow, ...APP_UPKEEP_TEXTS }

export const PREFERENCES_ALL_TEXTS: PreferencesTexts = { noWindow: CARD_ANSWERS.noWindow, ...PREFERENCES_TEXTS }
