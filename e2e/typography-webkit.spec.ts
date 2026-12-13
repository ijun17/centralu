import { test } from '@playwright/test'
import { typographyTests } from './fixtures/typography.js'

test.use({ browserName: 'webkit' })

typographyTests()
