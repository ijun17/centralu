import { test } from '@playwright/test'
import { replyImageTests } from './fixtures/reply-images.js'

test.use({ browserName: 'webkit' })

replyImageTests()
