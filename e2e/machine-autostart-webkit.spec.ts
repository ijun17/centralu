import { test } from '@playwright/test'
import { machineAutostartTests } from './fixtures/machine-autostart.js'

test.use({ browserName: 'webkit' })

machineAutostartTests()
