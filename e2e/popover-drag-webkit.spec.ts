import { test } from '@playwright/test'
import { popoverDragTests } from './fixtures/popover-drag.js'

test.use({ browserName: 'webkit' })

popoverDragTests()
