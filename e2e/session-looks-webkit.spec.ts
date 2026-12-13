import { test } from '@playwright/test'
import { sessionLookTests } from './fixtures/session-looks.js'

test.use({ browserName: 'webkit' })

sessionLookTests()
