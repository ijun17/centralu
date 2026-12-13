import { test } from '@playwright/test'
import { sidebarGroupTests } from './fixtures/sidebar-groups.js'

test.use({ browserName: 'webkit' })

sidebarGroupTests()
