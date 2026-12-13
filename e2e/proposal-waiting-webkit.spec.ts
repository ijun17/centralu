import { test } from '@playwright/test'
import { proposalWaitingTests } from './fixtures/proposal-waiting.js'

test.use({ browserName: 'webkit' })

proposalWaitingTests()
