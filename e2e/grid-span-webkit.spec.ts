import { test } from '@playwright/test'
import { gridSpanTests } from './fixtures/grid-span.js'

test.use({ browserName: 'webkit' })

gridSpanTests()
