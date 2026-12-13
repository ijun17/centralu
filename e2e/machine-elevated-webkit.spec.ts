import { test } from '@playwright/test'
import { machineElevatedTests } from './fixtures/machine-elevated.js'

test.use({ browserName: 'webkit' })

machineElevatedTests()
