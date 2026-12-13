import { test } from '@playwright/test'
import { remoteMachineToolsTests } from './fixtures/remote-machine-tools.js'

test.use({ browserName: 'webkit' })

remoteMachineToolsTests()
