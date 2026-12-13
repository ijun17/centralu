import { test } from '@playwright/test'
import { autoFollowTests } from './fixtures/auto-follow.js'

test.use({ browserName: 'webkit' })

autoFollowTests()
