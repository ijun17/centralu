import { test } from '@playwright/test'
import { rowApprovalTests } from './fixtures/row-approval.js'

test.use({ browserName: 'webkit' })

rowApprovalTests()
