import { test } from '@playwright/test'
import { firstPaintTests } from './fixtures/first-paint.js'

test.use({ browserName: 'webkit' })

firstPaintTests()
