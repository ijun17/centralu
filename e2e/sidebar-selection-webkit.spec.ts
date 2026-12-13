import { test } from '@playwright/test'
import { sidebarSelectionTests } from './fixtures/sidebar-selection.js'

test.use({ browserName: 'webkit' })

sidebarSelectionTests()
