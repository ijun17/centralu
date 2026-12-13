import { test } from '@playwright/test'
import { mailOpenAssistantTests } from './fixtures/mail-open-assistant.js'

test.use({ browserName: 'webkit' })

mailOpenAssistantTests()
