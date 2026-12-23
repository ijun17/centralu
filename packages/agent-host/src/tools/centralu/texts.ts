import type { HousekeepingTexts } from '../../sessions/archive/index.js'
import type { TrustTexts } from '../../projects/port.js'
import { cardDenied, cardWithdrawn } from '../../kernel/tool-answers.js'
import type { MiniappUpkeepTexts } from '../../miniapps/port.js'
import { APP_TRUST_TEXTS, APP_UPKEEP_TEXTS } from './app-texts.js'
import type { PreferencesTexts } from '../../preferences/port.js'
import { PREFERENCES_TEXTS } from './preference-texts.js'
import { LIMIT_TRUST_TEXTS } from './limits.js'
import { PROJECT_HOUSEKEEPING_TEXTS, PROJECT_TRUST_TEXTS } from './projects.js'
import { LOOKUP_TEXTS, NO_WINDOW } from './words.js'
import { REPORT_HOUSEKEEPING_TEXTS } from './reports.js'
import { SESSION_HOUSEKEEPING_TEXTS } from './sessions.js'
import { AGENT_HOUSEKEEPING_TEXTS } from './updates.js'

export const HOUSEKEEPING_TEXTS: HousekeepingTexts = { ...LOOKUP_TEXTS, ...SESSION_HOUSEKEEPING_TEXTS, ...AGENT_HOUSEKEEPING_TEXTS, ...PROJECT_HOUSEKEEPING_TEXTS, ...REPORT_HOUSEKEEPING_TEXTS }

const CARD_ANSWERS = {
  noWindow: NO_WINDOW,
  denied: (notDone: string) => cardDenied(`nothing was ${notDone}`),
  withdrawn: (notDone: string) => cardWithdrawn(notDone),
}

export const TRUST_TEXTS: TrustTexts = {
  ...LOOKUP_TEXTS,
  ...CARD_ANSWERS,
  ...PROJECT_TRUST_TEXTS,
  ...APP_TRUST_TEXTS,
  ...LIMIT_TRUST_TEXTS,
}

export const APP_UPKEEP_ALL_TEXTS: MiniappUpkeepTexts = { noWindow: CARD_ANSWERS.noWindow, ...LOOKUP_TEXTS, ...APP_UPKEEP_TEXTS }

export const PREFERENCES_ALL_TEXTS: PreferencesTexts = { noWindow: CARD_ANSWERS.noWindow, ...PREFERENCES_TEXTS }
