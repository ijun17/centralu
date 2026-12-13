import { test } from '@playwright/test'
import { linkedHostsTests } from './fixtures/linked-hosts-scenarios.js'
import { linkedHostsUiTests } from './fixtures/linked-hosts-ui-scenarios.js'

test.use({ browserName: 'webkit' })

linkedHostsTests()
linkedHostsUiTests()
