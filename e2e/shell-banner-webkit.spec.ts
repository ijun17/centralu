import { test } from '@playwright/test'
import { shellBannerTests } from './fixtures/shell-banner.js'

test.use({ browserName: 'webkit' })

shellBannerTests()
