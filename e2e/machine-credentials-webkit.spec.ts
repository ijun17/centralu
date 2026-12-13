import { test } from '@playwright/test'
import { machineCredentialsTests } from './fixtures/machine-credentials.js'

test.use({ browserName: 'webkit' })

machineCredentialsTests()
