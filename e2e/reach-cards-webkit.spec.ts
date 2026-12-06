import { test } from '@playwright/test'
import { reachCardsTests } from './fixtures/reach-cards.js'

/**
 * A session reaching past itself (#371, #561), in WebKit. The desktop app is WKWebView: the consent card answers by keyboard
 * and the link cards move focus between sessions, which the two engines run separately.
 */
test.use({ browserName: 'webkit' })

reachCardsTests()
