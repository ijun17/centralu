import { test } from '@playwright/test'
import { usageDonutGapTests } from './fixtures/usage-donut-gap.js'

test.use({ browserName: 'webkit' })

usageDonutGapTests()
