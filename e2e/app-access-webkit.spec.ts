import { test } from '@playwright/test'
import { appAccessTests } from './fixtures/app-access.js'

test.use({ browserName: 'webkit' })

appAccessTests()
