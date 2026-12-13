import { test } from '@playwright/test'
import { composerThumbnailTests } from './fixtures/composer-thumbnails.js'

test.use({ browserName: 'webkit' })

composerThumbnailTests()
