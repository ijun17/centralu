import { test } from '@playwright/test'
import { pageTests, presetTests, themeTests } from './fixtures/theme.js'

test.use({ browserName: 'webkit' })

themeTests()
pageTests()
presetTests()
