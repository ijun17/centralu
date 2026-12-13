import { test } from '@playwright/test'
import { machineConnectTests } from './fixtures/machine-connect.js'

test.use({ browserName: 'webkit' })

machineConnectTests()
