import { test } from '@playwright/test'
import { agentVersionsTests } from './fixtures/agent-versions.js'

test.use({ browserName: 'webkit' })

agentVersionsTests()
