import { test } from '@playwright/test'
import { boardReaderTests } from './fixtures/board-reader.js'

test.use({ browserName: 'webkit' })

boardReaderTests()
