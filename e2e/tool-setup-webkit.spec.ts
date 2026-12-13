import { test } from '@playwright/test'
import { toolSetupTests } from './fixtures/tool-setup.js'

test.use({ browserName: 'webkit' })

toolSetupTests()
