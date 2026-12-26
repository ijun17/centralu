import { test } from '@playwright/test'
import { sidebarFoldTests, childrenFoldTests } from './fixtures/sidebar-fold.js'

test.use({ browserName: 'webkit' })

sidebarFoldTests()
childrenFoldTests()
