import { test } from '@playwright/test'
import { appDragTests } from './fixtures/app-drag.js'

test.use({ browserName: 'webkit' })

appDragTests()
