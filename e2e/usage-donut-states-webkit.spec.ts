import { test } from '@playwright/test'
import { usageDonutStatesTests } from './fixtures/usage-donut-states.js'

test.use({ browserName: 'webkit' })

usageDonutStatesTests()
