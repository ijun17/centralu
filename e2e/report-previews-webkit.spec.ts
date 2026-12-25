import { test } from '@playwright/test'
import { reportPreviewTests } from './fixtures/report-previews.js'

test.use({ browserName: 'webkit' })

reportPreviewTests()
