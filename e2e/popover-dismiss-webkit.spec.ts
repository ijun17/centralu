import { test } from '@playwright/test'
import { popoverDismissTests } from './fixtures/popover-dismiss.js'

test.use({ browserName: 'webkit' })

popoverDismissTests()
