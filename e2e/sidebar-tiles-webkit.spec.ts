import { test } from '@playwright/test'
import { sidebarTileTests } from './fixtures/sidebar-tiles.js'

test.use({ browserName: 'webkit' })

sidebarTileTests()
