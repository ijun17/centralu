import { test } from '@playwright/test'
import { sidebarMachinesTests } from './fixtures/sidebar-machines.js'

test.use({ browserName: 'webkit' })

sidebarMachinesTests()
