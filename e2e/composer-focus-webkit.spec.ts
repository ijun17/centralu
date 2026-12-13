import { test } from '@playwright/test'
import { composerFocusTests } from './fixtures/composer-focus.js'

test.use({ browserName: 'webkit' })

composerFocusTests()
