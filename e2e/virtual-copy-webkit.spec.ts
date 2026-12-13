import { test } from '@playwright/test'
import { virtualCopyTests } from './fixtures/virtual-copy.js'

test.use({ browserName: 'webkit' })

virtualCopyTests()
