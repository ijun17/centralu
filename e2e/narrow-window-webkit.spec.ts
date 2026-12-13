import { test } from '@playwright/test'
import { narrowWindowTests } from './fixtures/narrow-window.js'

test.use({ browserName: 'webkit' })

narrowWindowTests()
