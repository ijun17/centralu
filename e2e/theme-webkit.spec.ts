import { test } from '@playwright/test'
import { presetTests, themeTests } from './fixtures/theme.js'

test.use({ browserName: 'webkit' })

themeTests()
presetTests()
