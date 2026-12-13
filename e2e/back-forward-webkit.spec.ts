import { test } from '@playwright/test'
import { backForwardTests } from './fixtures/back-forward.js'

test.use({ browserName: 'webkit' })

backForwardTests()
