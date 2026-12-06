import { test } from '@playwright/test'
import { appAccessTests } from './fixtures/app-access.js'

/** Another project's app tools (#371 part A), in WebKit — the desktop app's engine */
test.use({ browserName: 'webkit' })

appAccessTests()
