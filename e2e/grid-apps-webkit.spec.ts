import { test } from '@playwright/test'
import { gridAppTests } from './fixtures/grid-apps.js'

test.use({ browserName: 'webkit' })

gridAppTests()
