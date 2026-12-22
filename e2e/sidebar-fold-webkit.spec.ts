import { test } from '@playwright/test'
import { sidebarFoldTests, assistantFoldTests, childrenFoldTests } from './fixtures/sidebar-fold.js'

test.use({ browserName: 'webkit' })

sidebarFoldTests()
assistantFoldTests()
childrenFoldTests()
