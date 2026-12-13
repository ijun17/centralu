import { test } from '@playwright/test'
import { conversationCopiesTests } from './fixtures/conversation-copies.js'

test.use({ browserName: 'webkit' })

conversationCopiesTests()
