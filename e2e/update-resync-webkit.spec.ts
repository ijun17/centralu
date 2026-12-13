import { test } from '@playwright/test'
import { updateResyncTests } from './fixtures/update-resync.js'

test.use({ browserName: 'webkit' })

updateResyncTests()
