import { test } from '@playwright/test'
import { appPanelTests, sidebarDropTests } from './fixtures/project-screen.js'

test.use({ browserName: 'webkit' })

appPanelTests()
sidebarDropTests()
