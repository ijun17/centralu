import { test } from '@playwright/test'
import { signInWaysTests, toolSetupTests } from './fixtures/tool-setup.js'

test.use({ browserName: 'webkit' })

toolSetupTests()
signInWaysTests()
