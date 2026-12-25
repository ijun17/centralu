import { test } from '@playwright/test'
import { sidebarLayoutTests } from './fixtures/sidebar-layout.js'

test.use({ browserName: 'webkit' })

sidebarLayoutTests()
