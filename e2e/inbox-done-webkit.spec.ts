import { test } from '@playwright/test'
import { inboxDoneTests } from './fixtures/inbox-done.js'

test.use({ browserName: 'webkit' })

inboxDoneTests()
