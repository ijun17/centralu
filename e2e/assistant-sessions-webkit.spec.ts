import { test } from '@playwright/test'
import { assistantSessionsTests } from './fixtures/assistant-sessions.js'

test.use({ browserName: 'webkit' })

assistantSessionsTests()
