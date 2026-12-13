import { test } from '@playwright/test'
import { backgroundTasksTests } from './fixtures/background-tasks.js'

test.use({ browserName: 'webkit' })

backgroundTasksTests()
