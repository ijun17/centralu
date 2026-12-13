import { test } from '@playwright/test'
import { appThemeTests } from './fixtures/app-theme.js'

test.use({ browserName: 'webkit' })

appThemeTests()
