import { test } from '@playwright/test'
import { agentNoticesTests } from './fixtures/agent-notices.js'

test.use({ browserName: 'webkit' })

agentNoticesTests()
