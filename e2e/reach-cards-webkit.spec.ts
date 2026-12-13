import { test } from '@playwright/test'
import { reachCardsTests } from './fixtures/reach-cards.js'

test.use({ browserName: 'webkit' })

reachCardsTests()
