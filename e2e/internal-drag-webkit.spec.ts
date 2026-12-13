import { test } from '@playwright/test'
import { internalDragTests } from './fixtures/internal-drag.js'

test.use({ browserName: 'webkit' })

internalDragTests()
