import { test } from '@playwright/test'
import { templateTests } from './fixtures/page-templates.js'

test.use({ browserName: 'webkit' })

templateTests()
