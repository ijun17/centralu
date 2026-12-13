import { test } from '@playwright/test'
import { sidebarFoldTests, assistantFoldTests } from './fixtures/sidebar-fold.js'

test.use({ browserName: 'webkit' })

sidebarFoldTests()
assistantFoldTests()
