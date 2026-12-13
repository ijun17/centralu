import { test } from '@playwright/test'
import { usageNotReportedTests } from './fixtures/usage-not-reported.js'

test.use({ browserName: 'webkit' })

usageNotReportedTests()
