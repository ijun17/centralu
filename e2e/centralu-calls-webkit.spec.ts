import { test } from '@playwright/test'
import { centraluCallTests } from './fixtures/centralu-calls.js'

test.use({ browserName: 'webkit' })

centraluCallTests()
